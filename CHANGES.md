# Atualização do SabaraAI (v2)

## Para colocar no ar
1. Copie o conteúdo desta pasta por cima do repositório (mantenha o seu `.env`).
2. `npm run build:kb` — gera os 16 embeddings que faltam (precisa da GEMINI_API_KEY no `.env`; ~1 min). Sem isso esses 16 chunks usam só palavra-chave.
3. `npm test` — 18 testes (API simulada; não gasta cota).
4. Netlify: confira `GEMINI_API_KEY` (e, se quiser fallback, `GROQ_API_KEY`). Veja `.env.example`.
5. Deploy. O site agora serve só `public/`.

## O que mudou
- Modelo: `gemini-3.1-flash-lite` com fallback para `gemini-3.5-flash-lite` e depois Groq `qwen/qwen3.8-27b` (cada modelo tem cota gratuita própria). O 3.5 ficou em segundo porque vinha estourando o tempo por alta demanda; o `llama-3.3-70b-versatile` saiu da Groq.
- Segurança: chave no header (não na URL); validação de entrada; limite por IP; checagem opcional de origem; erros sem detalhes do provedor.
- Persona em `system_instruction`; conteúdo recuperado marcado como dado (anti prompt-injection).
- Bug corrigido: a pergunta atual era enviada duplicada ao modelo.
- Contexto: pergunta curta ("e o horário?") herda o assunto da anterior na busca.
- Embeddings amarrados ao hash do texto: editar a KB e rodar `build:kb` re-embeda só o que mudou; vetor velho nunca fica colado em texto novo.
- KB: chunks curtos fundidos (400 → 361); rascunho removido; placeholder "Nome do atual prefeito" neutralizado; Vinscol marcada como histórica + novo `kb/40-transporte-sabara-2026.md`.
- Busca do Google DESLIGADA por padrão (cota gratuita incerta nos modelos 3.x; `ENABLE_GOOGLE_SEARCH=1` liga).
- Data/hora de Brasília no prompt; "próximas saídas" calculadas no servidor.
- Front: fontes citadas, histórico limitado, saudação por hora, zoom liberado, acessibilidade básica, erro não deixa turno órfão.
- Service worker: HTML rede-primeiro, API nunca cacheada, versão v2.
- `publish = "public"`; docx/pptx/backup movidos para `docs/`.

## Horários de ônibus e vans
Pipeline pronto (`kb/transporte/README.md`), mas SEM dados: os Termos do Sou Sabará proíbem scrapers sem autorização. Com os dados em `kb/transporte/linhas.json`: `npm run build:transporte` e deploy.

## Não feito / limites
- Sem streaming (function síncrona).
- Rate limit é por instância (best-effort).
- Embeddings seguem em `gemini-embedding-001` (desligamento previsto 14/05/2028); migrar para `gemini-embedding-2` é `EMBEDDING_MODEL=... npm run build:kb`, não testado.
- Groq como fallback tem cota diária baixa em tokens: é reserva, não motor principal.
- Orçamento por pergunta: 9 s no total, 4 s por tentativa do Gemini, 2,5 s sempre guardados para o Groq (antes dois timeouts do Gemini consumiam tudo e o Groq nunca era tentado).
- Não testei contra a API real do Gemini/Groq (sem rede/chave no sandbox): só com respostas simuladas.
