// The names the library gives folders and files. The same as slugOf in
// documents_library.go, where the rules are explained.

function slug(text: string, most: number) {
  const all = text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)?.join('-') ?? ''
  if (all.length <= most) return all
  let cut = ''
  for (const letter of all) {
    if (cut.length + letter.length > most - 7) break
    cut += letter
  }
  return cut.replace(/-+$/, '') + '-' + nameCode(all)
}
function nameCode(text: string) {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193)
  return (hash & 0xffffff).toString(16).padStart(6, '0')
}
/** The server gives a new folder this name. Show it before it is made. */
export const folderSlug = (name: string) => slug(name, 40)
/** A dropped folder keeps its files together even without a letter in its name. */
export const droppedFolderName = (name: string) => folderSlug(name) || 'folder-' + nameCode(name)
/** The name an upload is kept under. */
export const fileSlug = (name: string) => {
  name = name.normalize('NFC')
  const ext = /\.[^.]*$/.exec(name)?.[0] ?? '', base = name.slice(0, name.length - ext.length)
  return (slug(base, 64) || 'document-' + nameCode(base)) + ext.toLowerCase()
}
