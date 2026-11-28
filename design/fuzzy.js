'use strict';

/** Match the search characters in order, allowing gaps in a name or path. */
function fuzzy(text, query) {
  const term = Array.from(query.trim().toLowerCase().replaceAll('\\', '/'));
  if (!term.length) return true;
  let offset = 0;
  for (const character of text.toLowerCase().replaceAll('\\', '/')) {
    if (character === term[offset] && ++offset === term.length) return true;
  }
  return false;
}

/** Rank exact paths and names ahead of partial or fuzzy matches. Keep catalog order within a rank. */
function matchingTargets(choices, query) {
  const term = query.trim().toLowerCase().replaceAll('\\','/');
  const words = term.split(/\s+/);
  const ranks = [[], [], [], [], []];
  for (const choice of choices) {
    const {name, searchable} = choice;
    if (!term) ranks[choice.current ? 0 : 1].push(choice);
    else if (searchable === term || name === term) ranks[0].push(choice);
    else if (name.startsWith(term)) ranks[1].push(choice);
    else if (searchable.includes(term) || name.includes(term)) ranks[2].push(choice);
    else if (words.every(word => searchable.includes(word) || name.includes(word))) ranks[3].push(choice);
    else if (words.every(word => fuzzy(searchable, word) || fuzzy(name, word))) ranks[4].push(choice);
  }
  return ranks.flat();
}

if (typeof module !== 'undefined') module.exports = {fuzzy, matchingTargets};
