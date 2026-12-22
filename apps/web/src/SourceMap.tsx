import {useLayoutEffect, useMemo, useRef, useState} from 'react'
import {Braces, ChevronLeft, ChevronRight, FileCode2, FlaskConical} from 'lucide-react'
import {fileDir, fileName} from './sourceExcerpt'
import {sourceLinks, type SourceLinkKind} from './sourceLinks'
import {layoutSourceMap} from './sourceMapLayout'
import './sourceMap.css'

type Props = {path: string; text: string; files: string[]; onSelect: (path: string) => void; onReturn: () => void}

const PAGE = 6
const label: Record<SourceLinkKind, string> = {import: 'Imports', test: 'Possible test', source: 'Possible source'}

export function SourceMap({path, text, files, onSelect, onReturn}: Props) {
  const paths = useMemo(() => sourceLinks(path, text, files), [path, text, files])
  const [offset, setOffset] = useState(0)
  const [size, setSize] = useState({w: 0, h: 0})
  const [hot, setHot] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const links = paths.slice(offset, offset + PAGE)
  const layout = useMemo(
    () => layoutSourceMap(size.w || 600, size.h || 360, links.length),
    [size.w, size.h, links.length],
  )

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const read = () => {
      const next = {w: el.clientWidth, h: el.clientHeight}
      setSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <section className="file-map" aria-label="Code map">
      {paths.length > 0 && (
        <div className="file-map-head row">
          <span className="muted">{paths.length} {paths.length === 1 ? 'link' : 'links'}</span>
          <span className="spacer" />
          {paths.length > PAGE && (
            <>
              <button type="button" className="icon" aria-label="Previous links" disabled={offset === 0} onClick={() => setOffset((v) => Math.max(0, v - PAGE))}>
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <span aria-live="polite">{offset + 1}–{offset + links.length}</span>
              <button type="button" className="icon" aria-label="Next links" disabled={offset + PAGE >= paths.length} onClick={() => setOffset((v) => v + PAGE)}>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      )}
      <div className="file-map-scroll scroll" ref={scrollRef}>
        <div
          className={'file-map-stage ' + layout.mode + (links.length ? '' : ' no-links')}
          style={{width: layout.width || '100%', height: layout.height || '100%'}}
        >
          {!!links.length && (
            <svg className="file-map-links" width={layout.width} height={layout.height} aria-hidden="true" focusable="false">
              {layout.curves.map((d, i) => {
                const link = links[i]
                if (!link) return null
                return (
                  <path
                    key={link.path}
                    className={'file-map-curve ' + link.kind + (hot === link.path ? ' hot' : '')}
                    d={d}
                    pathLength={1}
                  />
                )
              })}
            </svg>
          )}
          <button
            type="button"
            title={path}
            className="code-hub"
            style={{left: layout.hub.x, top: layout.hub.y, width: layout.hub.w, height: layout.hub.h}}
            onClick={onReturn}
          >
            <FileCode2 size={17} aria-hidden="true" />
            <span>
              <b>{fileName(path)}</b>
              <small>View code</small>
              <span className="file-map-path">{path}</span>
            </span>
          </button>
          {!paths.length && (
            <p className="file-map-empty" style={{top: layout.hub.y + layout.hub.h + 18}}>
              No direct links found in the indexed files.
            </p>
          )}
          {links.map((link, i) => {
            const box = layout.nodes[i]
            if (!box) return null
            const Icon = link.kind === 'test' ? FlaskConical : link.kind === 'source' ? FileCode2 : Braces
            return (
              <button
                key={link.path}
                type="button"
                className={'code-neighbor ' + link.kind}
                style={{left: box.x, top: box.y, width: box.w, height: box.h}}
                onClick={() => onSelect(link.path)}
                onMouseEnter={() => setHot(link.path)}
                onMouseLeave={() => setHot((current) => (current === link.path ? null : current))}
                onFocus={() => setHot(link.path)}
                onBlur={() => setHot((current) => (current === link.path ? null : current))}
                title={link.path}
              >
                <Icon size={16} aria-hidden="true" />
                <span>
                  <b>{fileName(link.path)}</b>
                  <small><span className="kind">{label[link.kind]}</span><span className="dir"> · {fileDir(link.path) || 'Project root'}</span></small>
                  <span className="file-map-path">{link.path}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="file-map-foot">
        <p>Relative JS and TS imports. Possible tests and sources match by filename.</p>
        {!!paths.length && (
          <p className="file-map-legend">
            <span><i className="import" /> Relative import</span>
            <span><i className="heuristic" /> Possible test or source</span>
          </p>
        )}
      </div>
    </section>
  )
}
