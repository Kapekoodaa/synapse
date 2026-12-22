import type {Kind,Point} from '../../../packages/shared/src/model'

export const starter:{title:string;kind:Kind;point:Point;body:string}[]=[
 {title:'Change list',kind:'note',point:{x:-224,y:-116},body:`# Change list

Atlas is a small Git changes viewer. It lists the working tree and shows one unified diff for the selected path.

Start with [[Git parser]]. Keep [[Rename rule]] when a path moves. Confirm [[Status codes]] before adding more file states.`},
 {title:'Git parser',kind:'note',point:{x:-448,y:-116},body:`# Git parser

Read \`git status --porcelain=v1 -z\`. Each record is two status letters, a space, then the path. Rename and copy records are followed by the source path.

~~~text
R  src/view.ts\\0src/pane.ts\\0
 M src/diff.ts\\0
?? notes/todo.md\\0
~~~

\`path\` is the destination. \`from\` is the source. Next step: [[Test renames]].`},
 {title:'Test renames',kind:'task',point:{x:-448,y:0},body:`# Test renames

- [ ] Rename \`src/pane.ts\` to \`src/view.ts\` and confirm the list shows \`src/pane.ts → src/view.ts\`
- [ ] Stage the rename and confirm \`from\` stays the old path
- [ ] Copy a file and confirm the source is not treated as deleted`},
 {title:'Rename rule',kind:'memory',point:{x:-448,y:-232},body:`# Rename rule

Porcelain \`-z\` prints the destination, then the source. Diff headers print \`rename from\` then \`rename to\`. Show \`from → path\`. Never swap those fields to match the list order.`},
 {title:'Status codes',kind:'note',point:{x:-224,y:-232},body:`# Status codes

1. \` M\` unstaged edit
2. \`M \` staged edit
3. \`A \` added
4. \`D \` deleted
5. \`R \` renamed, with \`from\`
6. \`??\` untracked`},
 {title:'Diff pane',kind:'note',point:{x:224,y:-116},body:`# Diff pane

Show one file at a time, with old and new line numbers. See [[Diff colors]], [[Hunk view]] and [[Empty diff]].`},
 {title:'Diff colors',kind:'memory',point:{x:0,y:-232},body:`# Diff colors

Use a muted add green and delete red. Keep context lines in the body color. Do not rely on color alone: keep the \`+\` and \`-\` signs.`},
 {title:'Hunk view',kind:'note',point:{x:224,y:-232},body:`# Hunk view

Keep the \`@@\` header, then the hunk body. Skip binary patches and show the path with a short note instead of the bytes.`},
 {title:'Empty diff',kind:'task',point:{x:448,y:-116},body:`# Empty diff

Cover a clean tree, an untracked file with no patch, and a truncated diff. Use the signs from [[Diff colors]] in each case that still has hunks.`},
 {title:'Changes API',kind:'note',point:{x:-224,y:116},body:`# Changes API

\`GET /changes\` returns the branch, the file list and the combined diff. Cap the file list and mark the payload when Git output is cut.

See [[Status payload]] and [[Error cases]].`},
 {title:'Status payload',kind:'note',point:{x:-448,y:116},body:`# Status payload

~~~json
{"branch":"main","files":[{"path":"src/view.ts","status":"R ","from":"src/pane.ts"}],"truncated":false}
~~~

\`from\` is present only for rename and copy.`},
 {title:'Error cases',kind:'note',point:{x:-448,y:232},body:`# Error cases

- The folder is not a Git repository
- \`HEAD\` is missing, so only index and work tree diffs exist
- Status or diff output hits the size cap`},
 {title:'Ship check',kind:'note',point:{x:224,y:116},body:`# Ship check

Run the [[Manual pass]] and record anything that stays in [[Known limits]].`},
 {title:'Manual pass',kind:'task',point:{x:448,y:116},body:`# Manual pass

- [ ] Open a dirty tree and select a renamed file
- [ ] Confirm the diff matches \`git diff HEAD -- src/view.ts\`
- [ ] Refresh after an edit made outside the viewer`},
 {title:'Known limits',kind:'note',point:{x:448,y:232},body:`# Known limits

No staging, commit or discard. Combined diff only. Rename detection follows Git. Untracked files appear in the list without a patch.`}
]
export const agentLayout = {codex:{x:0,y:232},grok:{x:-224,y:232},opencode:{x:224,y:232}}
