'use strict';

/** Match the search characters in order, allowing gaps in a name or path. */
function fuzzy(text, query) {
  const term = Array.from(query.trim().toLowerCase().replaceAll('\\', '/'));
  return inSequence(text.toLowerCase().replaceAll('\\','/'),term);
}

function inSequence(text,characters) {
  let offset=0;
  for (const character of characters) {
    const found=text.indexOf(character,offset);
    if (found<0) return false;
    offset=found+character.length;
  }
  return true;
}

/** Rank exact paths and names ahead of partial or fuzzy matches. Keep catalog order within a rank. */
function matchingTargets(choices, query, inCatalogOrder) {
  const term = query.trim().toLowerCase().replaceAll('\\','/');
  const words = term.split(/\s+/);
  const characters=words.map(word=>Array.from(word));
  const ranks = [[], [], [], [], []];
  for (const choice of choices) {
    const {name, searchable} = choice;
    let rank;
    if (!term) rank=choice.current ? 0 : 1;
    else if (searchable === term || name === term) rank=0;
    else if (name.startsWith(term)) rank=1;
    else if (searchable.includes(term) || name.includes(term)) rank=2;
    else if (words.every(word => searchable.includes(word) || name.includes(word))) rank=3;
    else {
      // Both pickers supply lowercase names and normalized searchable paths.
      const label=name.replaceAll('\\','/');
      if (!characters.every(part=>inSequence(searchable,part) || inSequence(label,part))) continue;
      rank=4;
    }
    ranks[rank].push(choice);
    inCatalogOrder?.push(choice);
  }
  return [].concat(...ranks);
}

if (typeof module !== 'undefined') module.exports = {fuzzy, matchingTargets};
