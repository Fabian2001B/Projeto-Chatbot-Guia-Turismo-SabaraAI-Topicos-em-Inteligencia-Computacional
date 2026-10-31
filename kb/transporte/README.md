# Horários de ônibus e vans de Sabará

O chat responde horários a partir de `kb/transporte/linhas.json` (que você cria), processado por `npm run build:transporte` em `netlify/functions/transport-lines.json`. O formato está em `linhas.exemplo.json`.

## Origem dos dados (importante)

A fonte pensada é o Sou Sabará (app.sousabara.com.br/mobilidade/onibus). Os Termos de Serviço deles (https://app.sousabara.com.br/termos, itens 4 e 6, versão de 29/06/2026) proíbem robôs, scrapers e meios automatizados sem autorização prévia e exigem autorização para reprodução comercial. Por isso este projeto NÃO traz scraper. Caminhos legítimos:

1. Pedir autorização por escrito (contato@sousabara.com.br) e, de preferência, um export (JSON/CSV/planilha) ou API. Registre a autorização em `fonte.autorizacao`.
2. Usar fontes oficiais com termos que permitam o uso (DER-MG para as linhas metropolitanas; Prefeitura de Sabará para o transporte municipal/suplementar) — confirme os termos de cada uma.

Os horários mudam: guarde `atualizado_em` de cada linha, e rode `npm run build:transporte` e faça deploy a cada atualização.

## Campos

- `codigo` (texto, único), `nome`, `categoria`: `suplementar` | `municipal` | `metropolitana`
- `itinerario`: lista de pontos; `atualizado_em`: `AAAA-MM-DD`; `url`: página da linha
- `horarios`: lista de `{ dias: util | sabado | domingo, saida: "ponto de partida", horas: ["HH:MM", ...] }`
- `observacoes`: legendas (ex.: "F = apenas dias úteis")

Dica: `domingo` vale para domingos e feriados.
