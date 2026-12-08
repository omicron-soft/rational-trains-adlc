// Every place this deployment's names may stand in the tree, each with its argument; names-944 fails on any other.
/** @typedef {{ path: string, phrase?: string, why: string }} AllowedName */
/** @typedef {{ name: 'repoName' | 'repoOwner', why: string }} OwnName */

/** @type {AllowedName[]} */
export const ALLOWED = [
  {
    path: 'ci/test/fixtures/taboo/patterns.json',
    why: "The taboo scan's regression patterns (#448, #1972): the scrub's cloud pattern names the first deployment's project and dataset so that a published line writing them fails the export and the system's lane. A test fixture the export leaves out, and a pattern, never a value a tool reads.",
  },
];

/** The repository's names that are the system's own where the system is the repository's root. @type {OwnName[]} */
export const SYSTEM_OWN = [
  {
    name: 'repoName',
    why: "At its own root the repository is the system and bears its name: `rational-trains` is the system's folder in every product, its names file, its product file, its package and its plugin, so the name stands on most lines of the tree as the system's own, never as a deployment's. The deployment's cloud names, the project and the dataset, stay checked over the whole tree; in a product the repository's name is its deployment's and checked.",
  },
  {
    name: 'repoOwner',
    why: "At its own root the owner is the owner of the system's home: the repository a product's copy names as its source, and the owner of the first product, the product the system was built in, whose issues and pages the system's docs, skills and evidence cite by full link. It is the system's fact there, as its name is; in a product the owner is its deployment's and checked.",
  },
];
