import { execFileSync } from 'node:child_process'
import { build } from 'vitepress'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

execFileSync(process.execPath, [join(import.meta.dirname, 'generate.mjs'), ...process.argv.slice(2)], { stdio: 'inherit' })
await build(import.meta.dirname)
const dist = join(import.meta.dirname, '.vitepress/dist')
const terms = /llms\.txt|llm|genai|tts|elevenlabs|gemini|openai|claude|codex/i
const html = (await readdir(dist, { recursive: true })).filter(file => file.endsWith('.html'))
if (!html.length) throw new Error('No HTML generated')
for (const file of html) {
  const fullPath = join(dist, file)
  let content = await readFile(fullPath, 'utf8')
  const upgraded = content.replace(
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
  )
  if (upgraded !== content) {
    content = upgraded
    await writeFile(fullPath, content)
  }
  const match = content.match(terms)
  if (match) throw new Error(`SWG content check failed in ${file}: ${match[0]}`)
}
console.log(`SWG content check passed for ${html.length} HTML files`)
