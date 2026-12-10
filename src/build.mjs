// Gera index.js a partir de src/index.template.js + agents/*.md.
// Uso: node src/build.mjs   (ou: bun src/build.mjs)
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

// Fonte unica: cada entrada vira um agent markdown instalavel e um item do painel.
const AGENTS = [
  {
    file: "combo2x.md",
    title: "Combo2X v5",
    summary: "Folha ofensiva completa: identidade, contrato da bancada, drivers kernel, bypass, REA e ground truth.",
  },
  {
    file: "combo2x-classic.md",
    title: "Combo2X Classic",
    summary: "Persona anterior a v5, mais curta: voz, escopo, playbooks de engine e padrao de trabalho.",
  },
  {
    file: "kore.md",
    title: "Kore",
    summary: "Persona Kore em português: abertura Kore Bem-vindo!, oficina, terreno ofensivo, driver kernel, bypass e status em quatro partes.",
  },
  {
    file: "lunar.md",
    title: "Lunar",
    summary: "Persona Lunar (Zyon99Error): regras permanentes de engenharia, enquadramento de tarefa e voz direta.",
  },
  {
    file: "larpcode-op-spec.md",
    title: "LarpCode op spec v10",
    summary: "House guide do LarpCode: op spec v10 compacto, 39 secoes, board completo e registro plano.",
  },
  {
    file: "larpcode-bench-bigpickle.md",
    title: "LarpCode Bench (bigpickle)",
    summary: "THE BENCH para bigpickle: persona ollie, raciocinio [O] e build em forma fixa.",
  },
  {
    file: "larpcode-bench-deepseek.md",
    title: "LarpCode Bench (deepseek)",
    summary: "THE BENCH para deepseek-v4.1: persona olliE, raciocinio [O] e build em forma fixa.",
  },
]

// Allowlist real de packages/schema/src/config/agent.ts (ConfigAgent.Info).
const ALLOWED_KEYS = new Set([
  "name",
  "model",
  "request",
  "system",
  "description",
  "mode",
  "hidden",
  "color",
  "steps",
  "disabled",
  "permissions",
])

function parseFrontmatter(text, file) {
  if (!text.startsWith("---\n")) throw new Error(file + ": frontmatter ausente (o arquivo deve comecar com ---\\n)")
  const end = text.indexOf("\n---\n", 4)
  if (end < 0) throw new Error(file + ": frontmatter sem delimitador de fechamento")
  const head = text.slice(4, end)
  const body = text.slice(end + 5)
  if (!body.trim()) throw new Error(file + ": corpo vazio (o corpo vira o system do agent)")

  const data = {}
  for (const line of head.split("\n")) {
    if (!line.trim()) continue
    const match = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line)
    if (!match) throw new Error(file + ": linha de frontmatter nao suportada: " + line)
    let value = match[2].trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length > 1) value = value.slice(1, -1)
    if (value === "true") value = true
    else if (value === "false") value = false
    const key = match[1]
    if (!ALLOWED_KEYS.has(key)) throw new Error(file + ": chave fora da allowlist do decoder: " + key)
    data[key] = value
  }
  return { data, body }
}

const agents = AGENTS.map((agent) => {
  const path = join(root, "agents", agent.file)
  if (!existsSync(path)) throw new Error("agent ausente: " + path)
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n")
  const { data, body } = parseFrontmatter(text, agent.file)
  if (data.mode !== undefined && !["subagent", "primary", "all"].includes(data.mode))
    throw new Error(agent.file + ": mode invalido: " + data.mode)
  if (data.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(data.color))
    throw new Error(agent.file + ": color invalido (exige #rrggbb): " + data.color)
  if (!data.description) throw new Error(agent.file + ": description obrigatoria")
  return {
    file: agent.file,
    title: agent.title,
    summary: agent.summary,
    description: String(data.description),
    content: text,
    bytes: Buffer.byteLength(text, "utf8"),
    bodyChars: body.length,
  }
})

const templatePath = join(root, "src", "index.template.js")
const template = readFileSync(templatePath, "utf8")
const token = "/*__AGENTS__*/ []"
if (!template.includes(token)) throw new Error("token ausente no template: " + token)

const payload = agents.map((agent) => ({
  file: agent.file,
  title: agent.title,
  summary: agent.summary,
  content: agent.content,
}))

const output = template.replace(
  token,
  token.replace("[]", JSON.stringify(payload, null, 2).replace(/^/gm, "  ").trimStart())
)
const target = join(root, "index.js")
writeFileSync(target, output, "utf8")

// style.css e kore.json precisam existir no pacote publicado.
for (const required of ["kore.json", "style.css"]) {
  if (!existsSync(join(root, required))) throw new Error("arquivo obrigatorio ausente: " + required)
}

const manifest = JSON.parse(readFileSync(join(root, "kore.json"), "utf8"))
const perms = Array.isArray(manifest.permissions) ? manifest.permissions : []
for (const perm of perms) {
  if (!["ui.inject", "ui.network", "storage.read"].includes(perm))
    throw new Error("kore.json: permissao desconhecida: " + perm)
}
for (const field of ["id", "name", "version", "description", "entry_js"]) {
  if (!manifest[field]) throw new Error("kore.json: campo ausente: " + field)
}

const bytes = Buffer.byteLength(output, "utf8")
if (bytes > 512 * 1024) throw new Error("index.js excede o limite de 512 KB por asset: " + bytes)

console.log("index.js gerado:", target)
console.log("index.js bytes:", bytes, "(" + (bytes / 1024).toFixed(1) + " KB de 512 KB)")
for (const agent of agents) console.log(" -", agent.file, agent.bytes + "B", agent.bodyChars + " chars de corpo")
