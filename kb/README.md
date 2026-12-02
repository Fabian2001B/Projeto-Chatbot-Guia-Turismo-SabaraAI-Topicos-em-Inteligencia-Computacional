# Base de conhecimento de Sabará — dividida por tema

Antes, tudo isso vivia em um único arquivo `base-conhecimento-sabara.md` com
quase 10 mil linhas (mantido agora só como backup em
`kb-original-backup/`). Ele foi dividido nos arquivos abaixo, um por tema,
para facilitar edição e futuras contribuições do grupo.

A divisão em arquivos é só organizacional — o retrieval do chatbot (em
`netlify/functions/chat.js`) continua funcionando por **cabeçalho** (`#`/`##`),
não por arquivo. `scripts/chunk-kb.js` lê todos os `.md` desta pasta, em
ordem alfabética, concatena e gera `netlify/functions/kb-chunks.json`.

## Como atualizar a base

1. Edite o arquivo do tema correspondente (ou crie um novo `.md` aqui).
2. Rode `node scripts/chunk-kb.js` na raiz do projeto.
3. Confirme que `netlify/functions/kb-chunks.json` foi atualizado e faça commit.

## Índice dos arquivos

| Arquivo | Tema |
|---|---|
| 01-visao-geral-ficha-tecnica.md | Ficha rápida, história resumida, geografia, política |
| 02-patrimonio-historico-geral.md | Patrimônio histórico (visão geral) |
| 03-igreja-nossa-senhora-do-o.md | Igreja de Nossa Senhora do Ó |
| 04-igreja-nossa-senhora-do-carmo.md | Igreja de Nossa Senhora do Carmo |
| 05-igreja-matriz-conceicao.md | Igreja Matriz de Nossa Senhora da Conceição |
| 06-igreja-rosario-dos-pretos.md | Igreja de Nossa Senhora do Rosário dos Pretos |
| 07-igreja-sao-francisco.md | Igreja de São Francisco de Assis |
| 08-museu-do-ouro.md | Museu do Ouro |
| 09-teatro-municipal.md | Teatro Municipal de Sabará |
| 10-historia-geral-sabara.md | Introdução e história geral (fonte adicional) |
| 11-geografia-localizacao.md | Geografia e localização |
| 12-lendas-urbanas-folclore.md | Lendas urbanas e folclore |
| 13-ciclo-do-ouro.md | O Ciclo do Ouro |
| 14-escravidao-em-sabara.md | Escravidão em Sabará |
| 15-arquitetura-barroco-mineiro.md | Arquitetura e Barroco Mineiro |
| 16-igrejas-patrimonio-religioso-geral.md | Igrejas e patrimônio religioso (visão geral) |
| 17-figuras-historicas.md | Figuras históricas importantes |
| 18-politica-administracao.md | Política e administração |
| 19-populacao-demografia.md | População e demografia |
| 20-bairros-distritos.md | Bairros e distritos |
| 21-educacao.md | Educação |
| 22-cultura-tradicoes.md | Cultura e tradições |
| 23-gastronomia.md | Gastronomia |
| 24-museus-teatros-visao-geral.md | Museus e teatros (visão geral) |
| 25-festas-eventos.md | Festas e eventos |
| 26-transporte-publico.md | Transporte público |
| 27-economia-atual.md | Economia atual |
| 28-turismo.md | Turismo |
| 29-catastrofes-desafios.md | Catástrofes e desafios |
| 30-midia-comunicacao.md | Mídia e comunicação |
| 31-sabara-hoje-2024.md | Sabará hoje (2024) |
| 32-jabuticaba-identidade-e-selo.md | Jabuticaba: selo, identidade e curiosidades (novo, pesquisado) |
| 41-onde-ficar-hospedagem.md | Onde ficar: pousadas e hotéis (com link do Google Maps) |
| 42-onde-comer-restaurantes.md | Onde comer: restaurantes por região (com link do Google Maps) |
| 43-ecoturismo-parques.md | Ecoturismo: Arraial Velho, Pompéu, Quinta dos Cristais, Chácara do Lessa |

## Cadastrar um evento à mão

Além da busca automática no site da Prefeitura (segunda e sexta), o grupo pode cadastrar eventos em `kb/eventos-manuais.json`. Serve para eventos divulgados em outro lugar, como o Instagram da Prefeitura ou o jornal. O guia usa esses eventos com prioridade e mostra o link da fonte.

1. Abra `kb/eventos-manuais.json`. Dá para editar no próprio GitHub, pelo lápis.
2. Copie um bloco `{ ... }` dentro de `"eventos"` e troque os dados. Separe cada bloco do próximo com vírgula.
   - **Obrigatórios:**
     - `titulo`;
     - `data_inicio` no formato `AAAA-MM-DD`;
     - `fonte_url`, o link da página onde a data aparece;
     - `cadastrado_em`, o dia em que você conferiu.
   - **Opcionais:** `data_fim`, `local` e `descricao`.
3. Se estiver no computador, rode `npm test`. O teste "eventos manuais" aponta o erro com o número do evento, por exemplo "evento 2: data_inicio deve ser AAAA-MM-DD".
4. Faça commit. O Netlify publica sozinho em cerca de 1 minuto.

Eventos que já passaram não aparecem mais como "próximos", mas ficam como histórico por cerca de 1 ano: é assim que o guia responde "quando foi o último festival?". Não precisa apagar nada. Um evento com erro no arquivo é ignorado, e os outros continuam funcionando.
| 44-horarios-e-funcionamento-2026.md | Horários e funcionamento 2026: Museu do Ouro fechado, igrejas, Teatro |
