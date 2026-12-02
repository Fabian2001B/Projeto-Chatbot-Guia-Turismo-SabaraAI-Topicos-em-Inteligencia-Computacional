// Função agendada (ver netlify.toml): toda segunda e sexta procura eventos
// oficiais de Sabará na internet, confere cada um na página da fonte e
// atualiza a base temporária que o chat consulta. Eventos que já passaram
// saem sozinhos. Detalhes da conferência em lib/eventos.js.

const { executarBusca } = require("./lib/eventos-busca");
const { lerEventos, salvarEventos } = require("./lib/eventos-store");
const { mesclar } = require("./lib/eventos");

const hojeSP = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // America/Sao_Paulo (sem horário de verão)

exports.handler = async (event) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { statusCode: 500, body: "sem GEMINI_API_KEY" };
  const hoje = hojeSP();
  try {
    const atual = await lerEventos(event, { semCache: true });
    const r = await executarBusca({ apiKey, hojeISO: hoje, log: (m) => console.log("[eventos]", m) });
    const eventos = mesclar(atual.eventos, r.aprovados, hoje);
    await salvarEventos(event, { atualizado_em: new Date().toISOString(), eventos });
    console.log(`[eventos] salvo: ${eventos.length} evento(s) vigente(s)`);
    console.log(`[eventos] ${hoje}: ${r.aprovados.length} confirmado(s) hoje, ${r.recusados.length} recusado(s)`);
    return { statusCode: 200 };
  } catch (e) {
    // falha na busca não apaga nada: a base de ontem continua valendo
    console.error("[eventos] falha:", e.message);
    return { statusCode: 500 };
  }
};
