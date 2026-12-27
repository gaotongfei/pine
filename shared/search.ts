// Quotes group a phrase. Everything else (including FTS operators) is literal.
export function searchTerms(query: string) {
  return Array.from(query.matchAll(/"([^"]*)"(?=\s|$)|\S+/gu), m => (m[1] ?? m[0]).trim()).filter(Boolean)
}

export function termPattern(terms: string[]) {
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp('(' + escaped.join('|') + ')', 'iu')
}
