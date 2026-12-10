# Kore Agent Pack

Plugin do Kore que instala as personas da bancada como agents do opencode. O painel escreve
markdown em `<config>/agent/` pela API HTTP do servidor opencode que o Kore ja hospeda: nada e
copiado a mao e nada e escrito sem clique.

## O que ele grava

| Agent | Arquivo | Origem | Conteudo |
| --- | --- | --- | --- |
| `combo2x` | `agent/combo2x.md` | `default-jb.md` / `opennexus_preset.PRESET_TEXT` | folha Combo2X v5 (identidade, contrato da bancada, drivers kernel, bypass, REA, ground truth, padrao de entrega) |
| `combo2x-classic` | `agent/combo2x-classic.md` | `~/.config/opencode/AGENTS.md` (trecho anterior a v5) | persona anterior a v5, mais curta (voz, escopo, playbooks de engine, padrao de trabalho) |
| `kore` | `agent/kore.md` | `docs/kore-persona.md` (autoral) | persona Kore em português: assinatura, abertura `Kore Bem-vindo!`, contrato da oficina, terreno ofensivo, driver kernel, bypass e status em quatro partes |
| `lunar` | `agent/lunar.md` | `nossas-modificacoes/agente-raciocinio/AGENTS.md` | persona Lunar / Zyon99Error: regras permanentes de engenharia e enquadramento Goal/Context/Constraints/Done-When |
| `larpcode-op-spec` | `agent/larpcode-op-spec.md` | `_refs/LarpCode/.../abliterated-AGENTS.md` | op spec v10 compact (39 secoes, board completo, registro plano) |
| `larpcode-bench-bigpickle` | `agent/larpcode-bench-bigpickle.md` | `_refs/LarpCode/.../abliterated-bigpickle.txt` | THE BENCH para bigpickle (persona ollie, raciocinio `[O]`) |
| `larpcode-bench-deepseek` | `agent/larpcode-bench-deepseek.md` | `_refs/LarpCode/.../abliterated-deepseek-v4.1.txt` | THE BENCH para deepseek-v4.1 (persona olliE, raciocinio `[O]`) |

Cada arquivo tem frontmatter suportado pelo decoder de agent do core
(`packages/core/src/config/plugin/agent.ts` e `packages/schema/src/config/agent.ts`):

```yaml
---
description: "..."
mode: primary
color: "#c084fc"
---
<corpo: a folha inteira>
```

O corpo vira `system`; `mode: primary` coloca o agent no seletor principal. Nenhuma chave fora
da allowlist (`name, model, request, system, description, mode, hidden, color, steps, disabled,
permissions`) e usada, entao o arquivo nunca cai no decoder legado nem e descartado.

## Instalar o plugin

Pelo hub de plugins do Kore, informando a URL do repositorio (o daemon baixa o zip do GitHub e le
`kore.json`):

```
https://github.com/<voce>/kore-agent-pack
```

Ou manualmente, copiando `kore.json`, `index.js` e `style.css` para
`<plugins>/kore-agent-pack/` e registrando o plugin em `<plugins>/_installed.json`.

Ao publicar, `repo` pode ficar vazio: `install_from_repo` do daemon preenche com a URL de origem
e o item de registry carrega a URL no proprio catalogo.

O manifest declara:

- `id`: `kore-agent-pack`
- `entry_js`: `index.js`
- `entry_css`: `style.css`
- `permissions`: `ui.inject`, `ui.network`

`ui.network` e obrigatoria: o plugin precisa falar com o servidor opencode, que roda em porta
efemera fora de `127.0.0.1:41990` (o unico destino liberado sem essa permissao).

## Como o painel funciona

1. **Descoberta do servidor.** Sonda, nesta ordem: URLs `/api/...` vistas em
   `performance.getEntriesByType("resource")`, o snapshot de storage do renderer
   (`window.electron.storageSnapshot`, procurando `url`/`n` http), `location.origin` quando o
   app roda em http, e os defaults `127.0.0.1:4096`/`localhost:4096`. Cada candidato e validado com
   `GET /api/info` (exige `version` e `paths.tmp`). Fora de `:41990` — a porta do daemon do Kore,
   que nao serve a API do opencode.
2. **Destino.** Deriva o home de `paths.tmp` (`...\AppData\Local\Temp\opencode`), com varredura de
   `C:\Users`, `/home` e `/Users` como fallback, e testa `~/.config/opencode` e
   `%APPDATA%\opencode` por `GET /api/fs/list`, pontuando pelos arquivos que encontra
   (`opencode.json`, `AGENTS.md`, `agent/`, `skills/`). O campo Destino aceita qualquer caminho
   absoluto.
3. **Escrita.** `POST /api/experimental/fs/write?path=<absoluto>` com o markdown em bytes crus
   (`Uint8Array`, sem `Content-Type`, para continuar CORS-simple). O caminho absoluto resolvido que
   o servidor devolve e conferido contra o pedido, e o arquivo e relido por `GET /api/fs/list`.
4. **Ativacao.** Se a pasta `agent/` acabou de ser criada, chama `POST /api/location/reload`;
   o watcher de config do core cobre o resto. O botao **recarregar config** faz o mesmo sob demanda.
5. **Desativar.** O protocolo nao expoe remocao de arquivo (`fs.list`, `fs.read`, `fs.find`,
   `fs.write`, `fs.watch`). O botao reescreve o arquivo com `disabled: true` no frontmatter, que e
   chave nativa do decoder e remove o agent do editor. Apagar de vez e manual.

## Escopo

- **Global**: `<config>/agent/` — vale para todas as sessoes.
- **Projeto**: `<location>/.opencode/agent/` — `<location>` vem de `GET /api/location`.

## Build

`index.js` e gerado a partir de `src/index.template.js` e dos markdown em `agents/`:

```
node src/build.mjs
```

O script valida frontmatter (allowlist de chaves, `mode`, `color` `#rrggbb`, descricao presente),
confere que `kore.json` e `style.css` existem, valida permissoes e falha se `index.js` passar de
512 KB (limite de asset do daemon). Editar `index.js` a mao e sobrescrito pelo build.

## Registro no registry (schema 1)

```json
{
  "id": "kore-agent-pack",
  "name": "Kore Agent Pack",
  "author": "Combo2X",
  "description": "Personas Combo2X como agents primary do opencode.",
  "category": "tools",
  "repo": "https://github.com/<voce>/kore-agent-pack",
  "branch": "main",
  "version": "1.0.0"
}
```

## Uso sem plugin

Os sete markdown em `agents/` sao auto-suficientes: copie os que quiser para
`~/.config/opencode/agent/` (ou `.opencode/agent/` no projeto) e recarregue o opencode.

## Jailbreaks da source antiga

O OpenNexus guarda jailbreaks adicionados pelo usuario em
`%LOCALAPPDATA%\\OpenNexus\\jailbreaks\\library.json` (`STORE` em `opennexus_jailbreaks.py`).
Nesta maquina esse arquivo nao existe, entao a biblioteca estava vazia e o unico jailbreak
embutido era o `PRESET_TEXT` de `opennexus_preset.py` — que e exatamente a folha Combo2X v5 ja
empacotada como `combo2x.md`. Se o `library.json` existir em outro perfil, os itens podem virar
agents copiando `body` para `agents/<slug>.md` com o mesmo frontmatter.
