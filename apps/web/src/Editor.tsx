import { useEffect, useLayoutEffect, useRef } from "react";
import { autocompletion, startCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, Prec, RangeSetBuilder, Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, drawSelection, keymap, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { parseLinks } from "../../../packages/shared/src/links";

const external = Annotation.define<boolean>();
const wikiMark = Decoration.mark({ class: "cm-wikilink" });

function buildWikiMarks(doc: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let cursor = 0;
  const links = parseLinks(doc).slice().sort((a, b) => a.start - b.start || a.end - b.end);
  for (const link of links) {
    if (link.start < cursor || link.end <= link.start) continue;
    builder.add(link.start, link.end, wikiMark);
    cursor = link.end;
  }
  return builder.finish();
}

function wikiLinks(onLinkRef: { current: (target: string) => void }) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildWikiMarks(view.state.doc.toString());
      }
      update(update: ViewUpdate) {
        if (update.docChanged) this.decorations = buildWikiMarks(update.state.doc.toString());
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      eventHandlers: {
        click(event: MouseEvent, view: EditorView) {
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos == null) return false;
          const hit = parseLinks(view.state.doc.toString()).find((link) => pos >= link.start && pos < link.end);
          if (!hit) return false;
          onLinkRef.current(hit.target);
          return true;
        },
      },
    },
  );
}

function completeWiki(linksRef: { current: string[] }) {
  return (context: CompletionContext): CompletionResult | null => {
    const token = context.matchBefore(/\[\[[^\]\n]*/);
    if (!token) return null;
    const query = token.text.slice(2).toLowerCase();
    return {
      from: token.from + 2,
      validFor: /^[^\]\n]*$/,
      options: linksRef.current
        .filter((title) => title.toLowerCase().includes(query))
        .map((title) => ({ label: title, apply: `${title}]]` })),
    };
  };
}

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.85em", fontWeight: "700", lineHeight: "1.3" },
  { tag: tags.heading2, fontSize: "1.45em", fontWeight: "650", lineHeight: "1.35" },
  { tag: tags.heading3, fontSize: "1.2em", fontWeight: "600", lineHeight: "1.4" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--accent)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.monospace, color: "var(--accent)" },
  { tag: [tags.quote, tags.meta, tags.comment], color: "var(--muted)" },
]);

const theme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "var(--text)", fontSize: "16px", height: "100%" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: '"Inter Variable", sans-serif', lineHeight: "1.75" },
  ".cm-content": { caretColor: "var(--accent)", fontFamily: '"Inter Variable", sans-serif' },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  ".cm-wikilink": { color: "var(--accent)", cursor: "pointer", textDecoration: "underline" },
  ".cm-gutters": { display: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)" },
  ".cm-panels, .cm-tooltip": { backgroundColor: "var(--surface)", color: "var(--text)", borderColor: "var(--muted)" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { background: "var(--accent)", color: "#16121f" },
}, { dark: true });

export function Editor({value,onChange,onLink,onSave,links,readOnly}: {value:string; onChange:(value:string)=>void; onLink:(target:string)=>void; onSave:()=>void; links:string[];readOnly?:boolean}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onLinkRef = useRef(onLink);
  const onSaveRef = useRef(onSave);
  const linksRef = useRef(links);
  const readOnlySlot = useRef(new Compartment());
  onChangeRef.current = onChange;
  onLinkRef.current = onLink;
  onSaveRef.current = onSave;
  linksRef.current = links;

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          EditorView.contentAttributes.of({"aria-label": "Markdown editor", tabindex: "0"}), history(), drawSelection(), EditorView.lineWrapping, markdown(),
          syntaxHighlighting(highlight), highlightSelectionMatches(), search({ top: true }),
          autocompletion({ override: [completeWiki(linksRef)] }), wikiLinks(onLinkRef), theme,
          Prec.highest(keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => { onSaveRef.current(); return true; } },
            ...searchKeymap, ...historyKeymap, ...defaultKeymap,
          ])),
          readOnlySlot.current.of([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some(t => t.annotation(external))) return;
            onChangeRef.current(update.state.doc.toString());
            const head = update.state.selection.main.head;
            if (update.state.sliceDoc(Math.max(0, head - 2), head) === "[[") startCompletion(update.view);
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => { view.destroy(); viewRef.current = null; };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === value) return;
    const max = value.length;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      annotations: [external.of(true), Transaction.addToHistory.of(false)],
      selection: { anchor: Math.min(view.state.selection.main.anchor, max), head: Math.min(view.state.selection.main.head, max) },
    });
  }, [value]);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlySlot.current.reconfigure([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
    });
  }, [readOnly]);

  return <div ref={hostRef} style={{ height: "100%" }} />;
}
