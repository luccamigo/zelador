export const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
export function searchRank(label: string, query: string) {
  const name = normalize(label),
    q = normalize(query.trim())
  if (!q) return 3
  if (name === q) return 0
  if (name.startsWith(q)) return 1
  let i = 0
  for (const char of name) if (char === q[i]) i++
  return i === q.length ? 2 : -1
}
