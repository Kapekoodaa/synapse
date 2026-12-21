import type {Kind,Point} from '../../../packages/shared/src/model'

export const starter:{title:string;kind:Kind;point:Point;body:string}[]=[
 {title:'Editorial direction',kind:'note',point:{x:-224,y:-116},body:`# Editorial direction

Atlas is a slow travel journal. Each issue follows one route through a city, with a map and stories from people who live there.

For the first issue, follow the shoreline in [[Helsinki]]. Use the [[Voice guide]] when editing interviews. Confirm the [[Issue outline]] before commissioning photography.`},
 {title:'Helsinki',kind:'note',point:{x:-448,y:-116},body:`# Helsinki

Start at the old market hall just as the first ferry leaves. Walk east toward Katajanokka. Look for small signs of the working port.

- Ferry crossings
- The morning market
- Ice along the quay

Next step: [[Plan the walk]].`},
 {title:'Plan the walk',kind:'task',point:{x:-448,y:0},body:`# Plan the walk

- [ ] Check the first ferry time
- [ ] Mark quiet places for interviews
- [ ] Plot a route under five kilometres`},
 {title:'Voice guide',kind:'memory',point:{x:-448,y:-232},body:`# Voice guide

Write in the present tense. Use concrete details and local names. Let people speak in their own words. Open with a scene.`},
 {title:'Issue outline',kind:'note',point:{x:-224,y:-232},body:`# Issue outline

1. A walk before breakfast
2. Three conversations
3. The view from the water
4. A fold-out map`},
 {title:'Visual identity',kind:'note',point:{x:224,y:-116},body:`# Visual identity

A pocket-sized guide with generous margins and space for annotations. See [[Color palette]], [[Type studies]] and [[Cover concept]].`},
 {title:'Color palette',kind:'memory',point:{x:0,y:-232},body:`# Color palette

Use warm paper and black ink with a single spot color. The first volume borrows its blue from the harbor before sunrise.`},
 {title:'Type studies',kind:'note',point:{x:224,y:-232},body:`# Type studies

Compare a sturdy serif for feature articles against a narrow sans for map labels. Print at actual size before choosing.`},
 {title:'Cover concept',kind:'task',point:{x:448,y:-116},body:`# Cover concept

Make three sketches of the harbor using only the two inks from [[Color palette]]. Test legibility at thumbnail size.`},
 {title:'Field recordings',kind:'note',point:{x:-224,y:116},body:`# Field recordings

Collect a short sound for every stop. Keep the unedited originals and log the location, time, and permission for each clip.

See [[Sound map]] and [[Interview prompts]].`},
 {title:'Sound map',kind:'note',point:{x:-448,y:116},body:`# Sound map

A listening companion to the printed journal. Include the ferry bell, gulls at the pier and the first trams turning onto the square.`},
 {title:'Interview prompts',kind:'note',point:{x:-448,y:232},body:`# Interview prompts

- What changes here in winter?
- Which sounds tell you what time it is?
- Where do you go when you have an hour to spare?`},
 {title:'Release plan',kind:'note',point:{x:224,y:116},body:`# Release plan

Reserve time for the [[Print proof]] and send advance copies to [[Bookshops]].`},
 {title:'Print proof',kind:'task',point:{x:448,y:116},body:`# Print proof

Check the folded map, trim size and contrast of the captions in daylight.`},
 {title:'Bookshops',kind:'note',point:{x:448,y:232},body:`# Bookshops

Start with independent bookshops near the route. Offer a listening copy and a map for the window.`}
]
export const agentLayout = {codex:{x:0,y:232},grok:{x:-224,y:232},opencode:{x:224,y:232}}
