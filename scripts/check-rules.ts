// Verifies the rules baseline picks real recipes (not just alphabetical fallbacks) for every event kind.
import { RulesProvider, candidateRecipes } from '../src/decide/index.js';
import { catalogMeta, DEMO_SCENE } from '../src/engine/index.js';
import type { EventKind } from '../src/types.js';
const catalog = catalogMeta();
const rules = new RulesProvider();
const kinds: EventKind[] = ['enter', 'click', 'hover', 'success', 'error', 'notify', 'exit'];
for (const kind of kinds) {
  for (const el of DEMO_SCENE.elements.slice(0, 4)) {
    const d = await rules.decide(DEMO_SCENE, { id: `e-${kind}-${el.id}`, sceneId: DEMO_SCENE.id, kind, targetIds: [el.id] }, catalog);
    const cands = candidateRecipes(kind, catalog).map((c) => String(c.value));
    console.log(kind.padEnd(8), el.role.padEnd(8), d.recipeByElement[el.id], cands[0] === d.recipeByElement[el.id] ? '(first-candidate fallback?)' : '');
  }
}
