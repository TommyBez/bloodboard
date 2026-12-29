import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

const name = process.argv[2]
if (process.argv.length !== 3 || !/^[a-z][a-z0-9_]*$/.test(name) || name === 'bloodboard') {
  console.error('Use a lowercase Blood package name, e.g. pnpm new ops')
  process.exit(1)
}

const template = new URL('../examples/pulse/', import.meta.url)
const target = new URL('../examples/' + name + '/', import.meta.url)
try {
  await mkdir(target)
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  console.error('examples/' + name + ' already exists. Choose another name.')
  process.exit(1)
}

const title = name.replaceAll('_', ' ').replace(/\b[a-z]/g, c => c.toUpperCase())
const source = await readFile(new URL('main.blood', template), 'utf8')
const pkg = await readFile(new URL('package.blood', template), 'utf8')
await writeFile(new URL('main.blood', target), source.replace('namespace pulse', 'namespace ' + name).replace('"Pulse"', JSON.stringify(title)))
await writeFile(new URL('package.blood', target), pkg.replace('"pulse"', JSON.stringify(name)))
await copyFile(new URL('style.css', template), new URL('style.css', target))
console.log('Edit examples/' + name + '/main.blood and run pnpm dev ' + name)
