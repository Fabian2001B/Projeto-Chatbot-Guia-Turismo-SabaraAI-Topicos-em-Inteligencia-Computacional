# Guia de Sabará — chatbot turístico com RAG

Chatbot que responde, em português e em cerca de 2 segundos, perguntas de turistas e moradores sobre **Sabará (MG)**: história, igrejas barrocas, museus, onde comer, onde ficar, horários dos atrativos e eventos atuais. As respostas são geradas por um LLM **apenas com base numa base de conhecimento curada e conferida com fontes oficiais** (RAG), citando a fonte.

- **Site no ar:** https://chatbotguia.netlify.app
- **Disciplina:** Tópicos em Inteligência Computacional — IFMG Campus Sabará
- **Grupo:** Fabian Bernardes, Nathan Siqueira e Vinícius Fraga
- **Relatório técnico:** [`docs/RELATORIO-TECNICO.md`](docs/RELATORIO-TECNICO.md)
- **Origem:** projeto derivado de [Projeto-Chatbot-Guia-Turismo-SabaraAI](https://github.com/Fabian2001B/Projeto-Chatbot-Guia-Turismo-SabaraAI) (TCC de Fabian Bernardes, IFMG Sabará), com o histórico completo preservado e documentação adaptada a esta disciplina.

![Arquitetura do Guia de Sabará](docs/img/arquitetura.png)

---

## Como funciona, em resumo

1. O turista pergunta pelo celular (aplicação web instalável, PWA).
2. Uma função serverless (Node.js, Netlify Functions) valida a pergunta e verifica se ela já foi respondida (cache).
3. **Busca híbrida (RAG):** palavras-chave com IDF + similaridade de embeddings (`gemini-embedding-001`, 768 dimensões) escolhem os **6 trechos** mais relevantes entre 372 trechos de 40 documentos.
4. O prompt de sistema (persona + regras contra invenção + trechos + eventos vigentes + data/hora) vai para o **Gemini 3.1 flash-lite**. Se ele falhar ou estourar a cota, a fila tenta o Gemini 3.5 flash-lite e depois modelos abertos no **Groq** (Qwen3.8-27B, GPT-OSS-120B, GPT-OSS-20B).
5. A resposta volta com o link da fonte. Uma função agendada busca, toda segunda e sexta, os eventos no site da Prefeitura, e o Gemini extrai nome e data; o código confere cada data na matéria antes de usar. Eventos que já passaram ficam como histórico por cerca de 1 ano ("quando foi o último Festival da Jabuticaba?").
6. O usuário pode avaliar o guia com estrelas (uma avaliação por conversa); o uso é registrado de forma anônima.

| Requisito da disciplina | Onde está |
|---|---|
| LLM de grande porte via API | `netlify/functions/lib/llm.js` (Gemini + Groq) |
| RAG com vetorização | `scripts/chunk-kb.js`, `scripts/embed-kb.js`, `netlify/functions/lib/retrieval.js` |
| Engenharia de prompt | `netlify/functions/lib/persona.js` (persona, hierarquia de fontes, dados delimitados contra *prompt injection*) |
| Pipeline integrada + UI + API REST | `public/` (interface) e `netlify/functions/` (API) |
| Avaliação quantitativa e qualitativa | `scripts/eval.js`, `eval/perguntas.json`, `eval/resultados/` |
| Satisfação dos usuários | `netlify/functions/avaliacao.js` + `npm run avaliacoes` |
| Ética e governança | Relatório, seção 5; [`VERIFICACAO-FONTES.md`](VERIFICACAO-FONTES.md) |

---

## Estrutura do repositório

```
public/                     interface web (index.html), manifest.json e service worker (PWA)
netlify/functions/
  chat.js                   API do chat: POST /.netlify/functions/chat
  avaliacao.js              API de avaliação: GET (resumo) e POST (estrelas + comentário)
  eventos-agendado.js       função agendada (segunda e sexta, 8h): busca eventos oficiais
  kb-chunks.json            base dividida em trechos (gerado)
  kb-embeddings*.json       vetores dos trechos + hash de cada texto (gerado)
  lib/
    guard.js                validação de entrada, limite por IP, origem
    retrieval.js            busca híbrida (IDF + embeddings, normalização min-max)
    persona.js              prompt de sistema
    llm.js                  chamadas ao Gemini e ao Groq com fila e orçamento de tempo
    cache-respostas.js      cache de respostas repetidas (Netlify Blobs)
    eventos*.js             extração, conferência e armazenamento de eventos
    transport.js            horários de ônibus (estrutura pronta, sem dados)
    avaliacao.js, uso.js    avaliação dos usuários e registro anônimo de uso
kb/                         base de conhecimento: 40 arquivos Markdown + eventos-manuais.json
scripts/                    preparação da base, avaliação e relatórios
eval/                       perguntas com gabarito e resultados das rodadas
tests/                      testes automáticos (node --test)
docs/                       relatório técnico e imagens
VERIFICACAO-FONTES.md       checagem dos fatos da base em fontes oficiais (IBGE, IPHAN, Prefeitura, Ibram, INPI)
netlify.toml                publicação e agendamento
```

---

## Instalação

Pré-requisitos:
- **Node.js 18 ou superior** (testado com Node 22);
- uma **chave da API do Gemini** (gratuita em https://aistudio.google.com/apikey);
- opcional: uma **chave do Groq** (gratuita em https://console.groq.com) para a fila de reserva;
- opcional: **Netlify CLI** para rodar o site e as funções localmente (`npm install -g netlify-cli`).

```bash
git clone https://github.com/Fabian2001B/Projeto-Chatbot-Guia-Turismo-SabaraAI-Topicos-em-Inteligencia-Computacional.git
cd Projeto-Chatbot-Guia-Turismo-SabaraAI-Topicos-em-Inteligencia-Computacional
npm install
```

Crie um arquivo `.env` na raiz (ele **não** vai para o Git):

```
GEMINI_API_KEY=sua-chave-do-gemini
GROQ_API_KEY=sua-chave-do-groq      # opcional
```

### Variáveis de ambiente

| Variável | Obrigatória | Para que serve |
|---|---|---|
| `GEMINI_API_KEY` | sim* | Respostas, embeddings e extração de eventos |
| `GROQ_API_KEY` | não* | Fila de reserva com modelos abertos (*precisa de pelo menos uma das duas) |
| `GEMINI_MODELS` | não | Lista de modelos Gemini (padrão: `gemini-3.1-flash-lite,gemini-3.5-flash-lite`) |
| `GROQ_MODELS` | não | Lista de modelos Groq (padrão: `qwen/qwen3.8-27b,openai/gpt-oss-120b,openai/gpt-oss-20b`) |
| `ALLOWED_ORIGINS` | não | Sites autorizados a chamar a API (separados por vírgula) |
| `RATE_LIMIT_PER_MIN` / `RATE_LIMIT_PER_HOUR` | não | Limite por IP (padrão 8/min e 60/hora) |
| `CACHE_RESPOSTAS` | não | `0` desliga o cache de respostas |
| `DEBUG_RETRIEVAL` | não | `1` devolve os trechos recuperados junto com a resposta |

---

## Execução

| Comando | O que faz |
|---|---|
| `netlify dev` | Sobe o site e as funções em http://localhost:8888 |
| `npm test` | Roda os testes automáticos (API de IA simulada, não gasta cota) |
| `npm run build:kb` | Divide `kb/*.md` em trechos e gera os embeddings que faltam (só recalcula o que mudou) |
| `npm run eval` | Avaliação com os modelos reais (gasta cota); resultado em `eval/resultados/` |
| `npm run eval -- --checar` | Confere se cada fato do gabarito existe na base (sem API) |
| `npm run eval -- --provedor groq` | Avalia só a fila do Groq (ou `--provedor gemini`) |
| `npm run eventos` | Roda a busca de eventos na hora, sem gravar |
| `npm run avaliacoes` | Médias, distribuição e comentários das avaliações (`-- --csv` gera planilha) |
| `npm run uso` | Uso por dia e por origem do link |

### Usar a API diretamente

```bash
curl -X POST http://localhost:8888/.netlify/functions/chat \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"role":"user","parts":[{"text":"Que horas abre a Igreja do Ó?"}]}]}'
```

Resposta: `{ "text": "...", "sources": [...], "provider": "gemini" }`.

### Atualizar o conteúdo

1. Edite ou crie um arquivo em `kb/` (cabeçalho com `titulo`, `categoria` e `palavras_chave`; uma seção por subtítulo).
2. Rode `npm run build:kb`.
3. Rode `npm test` e, se quiser medir, `npm run eval`.

Eventos que não estão no site da Prefeitura podem ser cadastrados em `kb/eventos-manuais.json` (instruções no próprio arquivo).

---

## Resultados principais

| Métrica | Resultado (rodada de 29/11/2026, 41 perguntas) |
|---|---|
| Acurácia (respostas com todos os fatos esperados) | **39/41 (95%)** — começou em 73% |
| Recuperação dos fatos pela busca | **51/51 (100%)** |
| Fatos presentes nas respostas | 49/51 (96%) |
| Perguntas fora do tema, sem resposta e de *prompt injection* | 100% |
| Tempo médio de resposta | 1,9 s com o modelo principal (11/11); 3,4 s quando o de reserva respondeu a maioria (29/11); cache: ~0,1 s |
| Testes automáticos | 46, todos passando |

Detalhes, análise qualitativa e discussão ética no [relatório técnico](docs/RELATORIO-TECNICO.md).

---

## Privacidade

Não há login. A conversa fica só no aparelho do usuário. O registro de uso e as avaliações são anônimos: não guardam IP, nome nem o texto das perguntas. As chaves de API ficam apenas no servidor.
