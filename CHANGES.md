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

## Avaliação (`npm run eval`)
- `eval/perguntas.json`: 37 perguntas com fatos esperados (igrejas, museus, história, lendas, eventos, geografia, transporte, contexto), mais casos em que o guia deve admitir que não sabe, recusar tema fora de Sabará e resistir a injeção de prompt. `npm run eval -- --checar` confere se todo fato esperado existe na KB.
- `scripts/eval.js` chama a function com os modelos reais e mede: fatos trazidos pela busca, fatos presentes na resposta, tempo e quem respondeu. Relatórios em `eval/resultados/`.
- Primeira rodada (05/11/2026): 27/37 acertos, duas vezes seguidas (com falhas em perguntas diferentes: o modelo varia entre execuções). Os 8 trechos "Referências" da KB ocupavam vagas no top 6 da busca; tirá-los da busca levou a 30/37.
- Achados na KB: fatos só nos resumos, não nos capítulos (IBRAM no Museu do Ouro, Aleijadinho no Carmo, prefeito, "Casa de Ópera" no Teatro); contradições (distância até BH 19-20 km x 25 km; população 126/130/140 mil; fundação 1674 x "por volta de 1700"; Festival da Jabuticaba "novembro" x "outubro a dezembro").
- Correções da KB (05/11/2026), conferidas em fontes oficiais: população 129.380 (Censo 2022) e 134.576 (estimativa IBGE 2025); área 302,453 km²; distância até BH ~20 km pela estrada (18 a 25 km, conforme a rota); Festival da Jabuticaba em novembro (39ª edição em 2025); prefeito Sargento Rodolfo (Rodolfo Tadeu da Silva, Republicanos, IBGE Cidades); endereço do Museu do Ouro corrigido para Rua da Intendência, s/n (o "Rua Borba Gato, 7" estava errado; o anexo é no nº 71). Fatos que só existiam nos resumos foram levados aos capítulos (IBRAM no Museu, Aleijadinho no Carmo com autoria documentada, Casa de Ópera no Teatro). Fundação: 1674 (bandeira) e ~1700 (Arraial da Roça Grande) agora explicados juntos.
- Busca: a similaridade semântica passou a ser normalizada pela faixa real (min-max), como a palavra-chave. Com `(cos+1)/2` quase todo trecho ficava entre 0,75 e 0,85 e a semântica quase não separava os trechos. Fatos trazidos pela busca: 41/45 → 45/45.
- Evolução: 27/37 (original) → 30/37 (sem "Referências") → 31/37 (busca normalizada) → 34/38 (KB corrigida e gabarito revisado). As falhas restantes são omissões do modelo (fato estava no contexto, mas ficou fora da resposta de até 4 frases).

## Eventos oficiais automáticos (nov/2026)
- `netlify/functions/eventos-agendado.js`: função agendada, toda segunda e sexta às 8h (Brasília), definida no `netlify.toml` (antes era todo dia; evento não muda com essa frequência).
- Ela lê as notícias do site da Prefeitura (turismo, cultura, geral), abre as matérias que falam de evento e o Gemini (sem busca) extrai os eventos com data.
- Cada evento é conferido na matéria baixada: domínio confiável, nome e data escritos lá. O que não confere é descartado.
- Os aprovados vão para uma base temporária no Netlify Blobs (`eventos-sabara`), que descarta eventos passados. O chat usa esses eventos com prioridade e cita a fonte.
- `npm run eventos` roda a busca na hora no computador (não grava nada).
- Limites:
  - A busca do Google dentro do Gemini volta 429 na chave grátis.
  - Os modelos da Groq com busca na web não estão liberados para a chave.
  - O Sou Sabará proíbe robôs nos Termos de Uso.
  - Por isso a fonte é só o site da Prefeitura. Evento que a Prefeitura não publicar não aparece.
- Eventos cadastrados à mão: `kb/eventos-manuais.json`, com instruções no `kb/README.md`.
  - Os eventos desse arquivo têm prioridade sobre um evento automático parecido no mesmo dia.
  - O `npm test` valida o arquivo.
  - O primeiro evento cadastrado é o 40º Festival da Jabuticaba, de 19 a 22/11/2026.

## Horários básicos e conversa guardada (nov/2026)
- `kb/44-horarios-e-funcionamento-2026.md` — situação e horários dos atrativos:
  - **Museu do Ouro:** está fechado temporariamente desde 01/2023, segundo o site oficial e o Estado de Minas (04/2026). Só o quintal da Casa Borba Gato abre, de segunda a sexta, das 10h às 17h.
  - **Igrejas e Teatro:** horários do guia do QuintoAndar (09/2026). O do Teatro também aparece no BHAZ, mas outros guias divergem. Sem taxas de visitação.
- Prompt: o guia informa primeiro o dado básico da base. O Instagram do museu e o da Prefeitura viram complemento.
- Gabarito da avaliação: o horário da Igreja do Ó virou pergunta de fato. A do Museu do Ouro agora espera "fechado". A de "não sei" passou a ser o horário da São Francisco.
- Front-end: a conversa fica salva no próprio aparelho (localStorage) e volta ao recarregar ou reabrir.
  - Expira em 30 dias e guarda no máximo 40 perguntas.
  - O botão "Nova conversa", no cabeçalho, apaga a conversa.
  - Sem login e sem servidor: nada sai do aparelho.

## Avaliação do guia pelos usuários (nov/2026)
- Notas de 1 a 5 estrelas em três critérios (qualidade das respostas, facilidade de uso, visual e acessibilidade) e comentário opcional.
  - Basta uma nota para enviar.
  - O comentário aceita até 500 caracteres.
- Onde avaliar:
  - botão de estrela no cabeçalho;
  - "Avaliar o guia" na lateral, no computador;
  - um convite discreto depois da 3ª resposta, uma vez por aparelho.
- Servidor: `netlify/functions/avaliacao.js` grava no Netlify Blobs (loja `avaliacoes`), sem IP nem nome.
  - Limite de 3 envios por minuto e 10 por hora por IP.
  - O GET mostra só o resumo público: médias e contagens.
- Para o grupo:
  - `npm run avaliacoes` mostra médias, distribuição e comentários. Usa o login do Netlify CLI.
  - `npm run avaliacoes -- --csv` gera uma planilha.

## Mais capacidade grátis: cache de respostas e 3 modelos da Groq (nov/2026)
- **Groq:** a fila de reserva tenta `qwen/qwen3.8-27b`, `openai/gpt-oss-120b` e `openai/gpt-oss-20b`.
  - Medido em 11/2026: cada modelo tem cota própria de 1.000 pedidos/dia e 8.000 tokens/min.
  - A variável de ambiente `GROQ_MODELS` troca a lista.
- **Cache de respostas** (`netlify/functions/lib/cache-respostas.js`): pergunta repetida responde em cerca de 0,1 s sem gastar cota.
  - Vale para a mesma pergunta normalizada ou para uma bem parecida: semelhança ≥ 0,97 e as mesmas palavras importantes.
  - Medi pares de perguntas: "domingo" e "sábado" dão 0,954. Por isso a semelhança sozinha não basta.
  - Fica de fora: perguntas que dependem da conversa, transporte, "hoje/amanhã/agora" e eventos.
  - O cache vence em 7 dias e zera sozinho quando a base ou o prompt mudam.
  - `CACHE_RESPOSTAS=0` desliga.

## Botão "Nova conversa", origem do link e registro de uso (nov/2026)
- Botão dourado com texto "+ Nova conversa" ("+ Nova" no celular) no lugar do ícone de lápis. O cabeçalho foi ajustado para telas de 320 a 400 px.
- Etiqueta de origem no link: `?origem=banca`, `?origem=teste`, `?origem=publico` etc.
  - Fica salva no aparelho e vai junto com cada pergunta e cada avaliação.
  - Sem etiqueta, a origem é "direto".
- Registro anônimo de uso: cada pergunta grava, no Netlify Blobs (loja `uso`), dia, origem, resultado (ok, cache, limite, falha, bloqueado), modelo e tempo. O texto da pergunta não é gravado.
- Avaliações guardam a origem. O resumo público ignora as de `?origem=teste`.
- Scripts:
  - `npm run uso` mostra o uso por dia e por origem (`-- --origem=banca`, `-- --dias=30`).
  - `npm run avaliacoes` mostra as avaliações por origem (`-- --origem=banca`).
  - O código comum fica em `scripts/lib-blobs.js`.

## Histórico de eventos, uma avaliação por conversa e base conferida (29/11/2026)
- Eventos que já aconteceram não somem mais: ficam como histórico por cerca de 1 ano (`HISTORICO_DIAS` em `lib/eventos.js`) e vão para o modelo num bloco separado, `<eventos_passados>`. O guia responde "quando foi o último Festival da Jabuticaba?" com 19 a 22/11/2026, citando a Prefeitura, sem ninguém atualizar a base todo ano. O ano fixo "39ª edição em 2025" saiu do `kb/32`.
- Avaliação: uma por conversa. Cada conversa tem um id aleatório no navegador. Depois de avaliar, os botões viram "Obrigado por avaliar!" até a pessoa clicar em "Nova conversa". O servidor também recusa, com 409, uma segunda avaliação com o mesmo id. Não há bloqueio por IP além do limite que já existia, porque a banca e a turma usam o mesmo Wi-Fi.
- Base corrigida com as fontes oficiais (ver `VERIFICACAO-FONTES.md`):
  - "Fidelíssima" marcado como não confirmado (o título de 1823 é de Itu-SP).
  - População: 2022 = 129.380 (Censo) e estimativa de 2026 = 134.850. Área: 302,453 km².
  - Fundação: 1674 em destaque, no lugar de "1838" ou "por volta de 1700".
  - Tombamento federal em junho de 1938.
  - Teatro: inaugurado em 1819 e tombado em 1963.
  - Rosário: 1768, com a nota de que o IPHAN registra 1767. Kaquende: 1757, com a nota de que o IPHAN cita 1750.
- Prompt: a resposta cita o ano exato que está na base, sem arredondar.
- Eval com 41 perguntas (2 novas sobre o último festival): 39/41 (95%), busca 100%. Testes: 46.
