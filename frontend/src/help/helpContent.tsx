import { useState } from "react";

/**
 * Conteúdo da Central de Ajuda. Tudo em português, sem jargão sem
 * explicação. Cada seção descreve O QUE aparece na tela, O QUE cada
 * botão faz e O QUE fazer quando algo dá errado.
 */

export interface HelpSection {
  id: string;
  group: string;
  title: string;
  /** Palavras extras para a busca (sinônimos que não aparecem no texto). */
  keywords: string;
  body: React.ReactNode;
}

// ── Peças de texto reutilizáveis ─────────────────────────────────────────

function Defs({ items }: { items: Array<[React.ReactNode, React.ReactNode]> }) {
  return (
    <dl className="help-defs">
      {items.map(([k, v], i) => (
        <div key={i} className="help-defs__row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Note({ kind = "info", children }: { kind?: "info" | "warn" | "danger"; children: React.ReactNode }) {
  return <div className={`help-note help-note--${kind}`}>{children}</div>;
}

function Cmd({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const text = children.trim();
  return (
    <div className="help-cmd">
      <pre>
        <code>{text}</code>
      </pre>
      <button
        type="button"
        className="help-cmd__copy"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            /* navegador sem permissão de área de transferência: o texto continua selecionável */
          }
        }}
      >
        {copied ? "Copiado" : "Copiar"}
      </button>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="help-table-wrap">
      <table className="help-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Btn = ({ children }: { children: React.ReactNode }) => <span className="help-kbd">{children}</span>;
const C = ({ children }: { children: React.ReactNode }) => <code className="help-inline-code">{children}</code>;

// ── Seções ───────────────────────────────────────────────────────────────

export const HELP_GROUPS = ["Começo", "Telas e botões", "Robô", "Conceitos", "Instalação", "Problemas e avisos"] as const;

export const HELP_SECTIONS: Array<HelpSection & { group: (typeof HELP_GROUPS)[number] }> = [
  // ───────────────────────────── Começo ─────────────────────────────
  {
    id: "visao-geral",
    group: "Começo",
    title: "O que é o Robô Trader IA",
    keywords: "inicio introducao sobre como funciona",
    body: (
      <>
        <p>
          O <strong>Robô Trader IA</strong> é um painel de análise do mercado de <strong>Futuros USDⓈ-M da Binance</strong> (Volume Profile e Order Flow) com um{" "}
          <strong>robô de sinais e execução</strong>. Todos os números vêm de dados reais da Binance. Quando ainda não há dado suficiente, o
          painel mostra <Btn>Sem dados</Btn> em vez de inventar um valor.
        </p>
        <p>O sistema tem três partes que trabalham juntas:</p>
        <Defs
          items={[
            [
              "Connector (Railway)",
              "Programa que fica ligado 24h num servidor na Europa. Recebe cada negócio da Binance ao vivo, soma tudo em barras de 1 minuto, lê as velas, gera sinais e, se você permitir, envia ordens.",
            ],
            [
              "Worker (Cloudflare)",
              "O “cérebro de dados”. Guarda as barras de 1 minuto, sinais, padrões e configurações no banco D1, recalcula a análise a cada minuto e entrega tudo pronto para o painel.",
            ],
            ["Painel (Cloudflare Pages)", "Esta tela. Só mostra e permite ajustar a seleção de sinais. Não envia ordens sozinho."],
          ]}
        />
        <p>
          O fluxo é: <strong>Binance → Connector → Worker (banco) → Painel</strong>.
        </p>
        <Note>
          Clique no <Btn>?</Btn> ao lado de qualquer título para abrir esta ajuda direto na explicação daquela parte.
        </Note>
      </>
    ),
  },
  {
    id: "primeiros-passos",
    group: "Começo",
    title: "Primeiros passos (resumo)",
    keywords: "ordem roteiro checklist comecar",
    body: (
      <>
        <ol>
          <li>Instale Node.js 20+ e Git, e crie contas na Cloudflare, Railway e GitHub.</li>
          <li>Extraia o zip e envie o projeto para o GitHub (seção “Subir para o GitHub”).</li>
          <li>Crie o banco D1 e as senhas (seções “Banco de dados” e “Senhas”).</li>
          <li>Publique o Worker e o Painel (seção “Deploy”).</li>
          <li>Suba o Connector no Railway, região Europa, em modo papel.</li>
          <li>
            Acompanhe 1–2 semanas em <strong>papel</strong>, depois 4–8 semanas em <strong>testnet</strong>.
          </li>
          <li>Só então, se os resultados da testnet baterem com o histórico, use dinheiro real com valor pequeno.</li>
        </ol>
        <Note kind="warn">Nada deste sistema foi executado contra a Binance real durante o desenvolvimento. Os modos papel e testnet existem para você validar com segurança.</Note>
      </>
    ),
  },

  // ───────────────────────────── Telas e botões ─────────────────────────────
  {
    id: "barra-superior",
    group: "Telas e botões",
    title: "Resumo do mercado (aba Mercado)",
    keywords: "topo preco status conexao bolinha cor confluence",
    body: (
      <>
        <p>A primeira faixa da aba Mercado resume o ativo agora.</p>
        <Defs
          items={[
            [
              "Bolinha colorida",
              <>
                Idade do último negócio recebido. <strong style={{ color: "var(--bullish)" }}>Verde “Ao vivo”</strong> = até 45 s;{" "}
                <strong style={{ color: "var(--accent)" }}>amarelo “Desatualizado”</strong> = até 5 min (o connector atrasou);{" "}
                <strong style={{ color: "var(--bearish)" }}>vermelho “Parado”</strong> = mais que isso ou sem dados. A idade é recalculada no seu
                aparelho a cada 5 s — se o painel parar de receber respostas, o preço antigo fica apagado e a cor muda sozinha.
              </>,
            ],
            ["BTCUSDT", "O ativo exibido (contrato perpétuo BTC contra USDT)."],
            ["Preço", "Último preço negociado. Atualiza a cada ~15 s (o connector envia os dados agrupados a cada 15 s)."],
            [
              "Contexto",
              "Alta, Baixa ou Neutro, conforme o Confluence Score. É uma leitura do momento, não uma ordem de compra ou venda. Com a etiqueta “antigo”, a análise não pôde ser atualizada e o valor é da última vez que deu certo.",
            ],
            [
              "Confluence Score",
              "Nota de −10 a +10 que soma fatores medidos (estrutura, delta, imbalance etc.) com pesos fixos, no último minuto FECHADO. É recalculada uma vez por minuto. NÃO é chance de acerto.",
            ],
            [
              <Btn key="q">?</Btn>,
              "Os botões redondos de interrogação ao lado de um nome abrem uma explicação curta. Clique de novo, fora do balão ou aperte Esc para fechar.",
            ],
            [<Btn key="a">Ajuda</Btn>, "Abre esta central de ajuda."],
          ]}
        />
      </>
    ),
  },
  {
    id: "cartoes",
    group: "Telas e botões",
    title: "Cartões de contexto (aba Mercado)",
    keywords: "poc vah val delta volume imbalance estrutura cartao",
    body: (
      <>
        <p>Os cartões logo abaixo da barra mostram o “mapa” do preço na última hora:</p>
        <Defs
          items={[
            ["POC", "Preço onde mais se negociou. Costuma funcionar como ímã ou como suporte/resistência."],
            ["VAH", "Topo da área de valor (faixa com ~70% do volume)."],
            ["VAL", "Fundo da área de valor."],
            [
              "Delta",
              <>
                Compras agressivas menos vendas agressivas no último MINUTO FECHADO (o minuto em andamento tem volume parcial e enganaria).{" "}
                <span style={{ color: "var(--bullish)" }}>Verde</span> = predominância compradora; <span style={{ color: "var(--bearish)" }}>vermelho</span> = vendedora.
              </>,
            ],
            ["Volume (1 min)", "Quantidade negociada no último minuto fechado (em BTC)."],
            [
              "Imbalance",
              "“Compradores dominam” ou “Vendedores dominam” quando um lado domina fortemente alguma faixa de preço; “Equilibrado” quando não. Sozinho, não é sinal.",
            ],
            ["Estrutura", "Alta (topos e fundos subindo), Baixa (descendo) ou Neutro."],
          ]}
        />
        <p>
          Um cartão com <Btn>Sem dados</Btn> significa que ainda não há negócios suficientes. Some sozinho alguns minutos depois de o connector ser
          ligado. Toque no <Btn>?</Btn> de cada cartão para a explicação curta.
        </p>
      </>
    ),
  },
  {
    id: "alerta-critico",
    group: "Telas e botões",
    title: "Faixa vermelha de alerta crítico",
    keywords: "erro vermelho atencao banner aviso",
    body: (
      <>
        <p>
          Aparece no topo quando o robô registrou um problema grave nas últimas 24h (por exemplo: stop de proteção não confirmado, posição
          encontrada sem dono, chave recusada). Mostra até 3 alertas com hora, ativo e mensagem. O robô continua tentando resolver sozinho (veja
          “Vigilância de posições”), mas confira na Binance.
        </p>
        <Note kind="danger">
          Se ela aparecer com o robô em testnet ou real: abra a Binance e confira se há posição aberta sem stop. Em caso de dúvida, ative o freio de
          emergência (<C>BOT_KILL_SWITCH=true</C> no Railway) e me envie a mensagem do alerta.
        </Note>
      </>
    ),
  },
  {
    id: "secoes",
    group: "Telas e botões",
    title: "Como a tela está organizada",
    keywords: "abas tela layout acordeao abrir fechar mais menos onde fica",
    body: (
      <>
        <p>
          No computador tudo cabe numa tela. À esquerda, o <strong>robô</strong>: ligar, pausar, emergência, desligar, valor, modelo e horário. À direita, as{" "}
          <strong>operações ao vivo</strong>, com Abortar, e a conta demo. No meio, as abas: <strong>Operar</strong> (gráfico, Comprar e Vender),{" "}
          <strong>Sinais com IA</strong>, <strong>Mercado</strong>, <strong>Histórico</strong>, <strong>Agendar</strong> e <strong>Ajustes</strong> (modo
          Paper, Testnet ou Real, avisos e editor). No celular, a ordem é robô, operações e abas.
        </p>
        <p>
          Dentro das abas, clique no título (ou no <Btn>+</Btn>) para abrir uma seção. Fechar ou trocar de aba não apaga o que você digitou.
          <strong>Nomes novos:</strong> Desligar é o antigo PARAR TUDO, Religar é o antigo Religar tudo e Ligar é o antigo Liberar.
        </p>
        <Defs
          items={[
            ["Padrões de vela e sinais de entrada", "Sinais da memória de padrões (aberta por padrão)."],
            ["Editar robô", "Onde você ajusta perfis, acerto mínimo, indicadores e estratégias."],
            ["Sinais e histórico do robô", "Modo atual, estratégias aprovadas, sinais, operações e motivos de não-entrada."],
            ["Volume Profile", "Tabela dos níveis de preço com mais volume."],
            ["Order Flow (minuto a minuto)", "Últimos minutos fechados com delta e delta acumulado."],
            ["Eventos", "Absorção, exaustão, BOS e CHOCH detectados."],
            ["Backtesting", "Mede o que aconteceu depois dos sinais já gravados."],
            ["Como isso é calculado", "Explicação técnica de cada número."],
          ]}
        />
      </>
    ),
  },
  {
    id: "padroes",
    group: "Telas e botões",
    title: "Padrões de vela e sinais de entrada",
    keywords: "memoria sinal compra venda cartao calibracao walk-forward padroes salvos 15m 1h",
    body: (
      <>
        <p>
          A <strong>memória de padrões</strong> anota cada padrão de vela (e cada sinal das estratégias) que aparece num candle fechado, junto com o
          contexto dos indicadores, e mede o que o preço fez depois. Quando o mesmo padrão volta no mesmo contexto e o histórico dele passa no filtro,
          sai um <strong>sinal de entrada</strong>.
        </p>

        <h4>Bloco “Sinais de entrada”</h4>
        <p>Cada cartão verde (compra) ou vermelho (venda) mostra:</p>
        <Defs
          items={[
            ["SINAL DE COMPRA/VENDA · ativo · tempo gráfico", "Direção, ativo e tempo do candle (ex.: 15m)."],
            ["Nome do padrão", "Ex.: “Martelo”, “Engolfo de alta” ou o nome da estratégia."],
            ["Acerto histórico X% (n=Y)", "Em Y vezes que esse padrão apareceu neste contexto, X% chegaram ao alvo antes do stop."],
            ["mínimo provável", "Estimativa pessimista do acerto real, levando em conta o tamanho da amostra. É ela que precisa ficar acima do empate."],
            ["empate", "Acerto necessário só para não perder dinheiro com esse alvo, já contando custos."],
            ["resultado médio", "Ganho médio por operação em R (veja “Glossário”). Precisa ser positivo."],
            ["ref · stop · alvo", "Preço de referência de entrada, onde fica o stop e onde fica o alvo; entre parênteses, o alvo em R."],
            [
              "Linha final",
              "“O robô tentou entrar” (laranja) quando ele vai operar, ou “Só sinal — motivo” quando apenas avisa (ex.: opção de operar desligada).",
            ],
          ]}
        />

        <h4>Bloco “Padrões vistos nos últimos fechamentos”</h4>
        <p>
          Lista os padrões detectados nos candles mais recentes, mesmo os que não viraram sinal. Cada linha diz o acerto e a amostra, e termina com{" "}
          <strong>SINAL</strong> ou com o motivo da recusa — por exemplo “amostra 8 &lt; 20”, “acerto 62% &lt; 70%”, “confiança baixa” ou “resultado médio ≤ 0
          após custos”.
        </p>

        <h4>Bloco “Calibração”</h4>
        <p>
          Simulação honesta (walk-forward): em cada momento do passado, a memória só sabia o que já tinha acontecido até ali. Mostra quanto cada nível
          de acerto mínimo “custa” em número de entradas.
        </p>
        <Table
          head={["Coluna", "O que significa"]}
          rows={[
            ["Perfil", "Equilibrado ou Alta taxa de acerto."],
            ["Acerto mín.", "O filtro testado (ex.: 60%, 70%, 80%). A linha destacada é a sua configuração atual."],
            ["Entradas/semana", "Quantos sinais por semana esse filtro teria dado."],
            ["Acerto realizado", "O que de fato aconteceu depois das entradas (com a amostra n)."],
            ["Prometido", "O acerto que o histórico mostrava na hora de cada entrada. Se ficar muito acima do realizado, o padrão era sorte."],
            ["E[R]", "Resultado médio por operação, em R. Verde = positivo."],
          ]}
        />
        <p>Abaixo da tabela, cada perfil diz “liberado para operar” ou o motivo de não estar liberado.</p>

        <h4>Bloco “Padrões salvos”</h4>
        <p>
          Os botões <Btn>15m</Btn> <Btn>1h</Btn> trocam o tempo gráfico exibido. A tabela lista cada combinação padrão + contexto já vista:
        </p>
        <Table
          head={["Coluna", "O que significa"]}
          rows={[
            ["Padrão", "Nome do padrão; ↑ = compra, ↓ = venda."],
            ["Contexto", "Faixas dos indicadores naquele momento (ex.: alta · neutro · alto)."],
            ["n", "Quantas vezes já aconteceu."],
            ["Acerto", "Porcentagem que atingiu o alvo antes do stop."],
            ["Mín. provável", "Acerto pessimista considerando a amostra."],
            ["Empate", "Acerto necessário para empatar com esse alvo."],
            ["E[R]", "Resultado médio por operação, depois dos custos."],
            ["Situação", "“dá sinal” ou o motivo da recusa."],
          ]}
        />
      </>
    ),
  },
  {
    id: "editor",
    group: "Telas e botões",
    title: "Editar robô",
    keywords: "configuracao perfil acerto minimo amostra alvo indicadores estrategias salvar descartar senha admin_token",
    body: (
      <>
        <p>
          Aqui você muda <strong>como o robô escolhe os sinais</strong>. Modo (papel/testnet/real), teto de risco e chaves da
          Binance <strong>não</strong> aparecem aqui de propósito: ficam só no Railway, para que esta senha nunca baste para arriscar mais dinheiro.
        </p>

        <h4>Memória de padrões (3 caixas de seleção)</h4>
        <Defs
          items={[
            ["Gerar sinais de entrada…", "Liga ou desliga os sinais da memória. Desligado, ela continua aprendendo, mas não avisa."],
            [
              "O robô também opera esses sinais",
              <>
                Além de avisar, o robô envia a ordem (passando pelas travas de risco). Em testnet e real também exige{" "}
                <C>PATTERN_TRADING_ALLOWED=true</C> no Railway — as duas chaves precisam estar ligadas.
              </>,
            ],
            ["Aprender também com os sinais das estratégias", "Inclui na memória os sinais das 5 estratégias clássicas, além dos padrões de vela."],
          ]}
        />

        <h4>Perfil ativo</h4>
        <p>Escolha um dos dois com o botão redondo. Cada perfil tem 3 campos:</p>
        <Defs
          items={[
            ["Equilibrado", "Alvo padrão de 1R: ganha o mesmo que arrisca. Busca lucro médio positivo com bom acerto."],
            ["Alta taxa de acerto", "Alvo padrão de 0,75R: alvo mais curto, acerta mais vezes, mas cada erro custa mais que cada acerto."],
            ["Alvo (R)", "Distância do alvo em múltiplos do stop (0,5 a 5). Alvo menor = mais acertos, ganhos menores."],
            ["Acerto mínimo (%)", "Só dá sinal se o histórico do padrão tiver pelo menos esse acerto (30 a 99; padrão 70)."],
            ["Amostra mínima", "Quantas repetições o padrão precisa ter antes de ser considerado (10 a 500; padrão 30)."],
          ]}
        />
        <p>
          Os campos aceitam ser apagados e redigitados; valor inválido fica com borda vermelha e uma mensagem embaixo, e o botão Salvar só libera
          quando tudo estiver certo. O texto abaixo dos campos mostra o <strong>empate</strong> calculado pelo Worker com os stops REAIS já
          registrados (taxas e slippage incluídos). Se aparecer em vermelho “Seu acerto mínimo está abaixo do empate”, aumente o acerto mínimo.
        </p>
        <p>Referência (taxa taker + slippage):</p>
        <Table
          head={["Alvo", "Empate com stop de 0,6%", "Com stop de 1%"]}
          rows={[
            ["0,75R", "≈ 72%", "≈ 66%"],
            ["1R", "≈ 63%", "≈ 58%"],
            ["1,5R", "≈ 52%", "≈ 48%"],
            ["2R", "≈ 44%", "≈ 41%"],
          ]}
        />
        <Note kind="warn">
          Por isso o antigo alvo de 0,5R saiu: com stop curto, as taxas comiam até 0,4R por operação e era preciso acertar ~90% só para empatar.
        </Note>

        <h4>Indicadores do contexto (até 4)</h4>
        <p>
          Definem o que conta como “mesmo contexto”. Cada indicador a mais deixa o padrão mais específico, mas divide a amostra: menos repetições, menos
          sinais. Padrão de fábrica: Tendência e Volatilidade (menos divisões = amostras maiores e estatística mais confiável).
        </p>
        <Defs
          items={[
            ["Tendência (EMA20 × EMA50)", "alta, baixa ou lateral (médias alinhadas e preço do mesmo lado)."],
            ["RSI 14", "sobrevendido (<30), fraco (30–45), neutro (45–55), forte (55–70), sobrecomprado (>70)."],
            ["Volatilidade (ATR%)", "baixa, normal ou alta, comparada aos 100 candles anteriores."],
            ["Volume vs. média", "baixo (<0,7× a média de 20), normal ou alto (>1,5×)."],
            ["Posição no range de 20 candles", "fundo (20% inferiores), meio ou topo (20% superiores)."],
            ["Funding", "negativo, normal ou alto (taxa paga entre comprados e vendidos)."],
          ]}
        />

        <h4>Estratégias clássicas ligadas</h4>
        <Defs
          items={[
            ["Rompimento de range", "Preço sai de uma consolidação com volume."],
            ["Varredura de liquidez", "Falso rompimento de um nível-chave que volta para dentro."],
            ["Funding extremo", "Funding muito alto ou baixo com confirmação de preço contrária à multidão."],
            ["Reversão por capitulação", "Sequência forte de candles na mesma direção seguida de reação."],
            ["Compressão de volatilidade", "Rompimento depois de um período de volatilidade muito baixa."],
            ["Rompimento das Tartarugas", "Fechamento além da máxima ou mínima das 55 velas anteriores, stop de 2 ATR e alvo de 3× o risco. Segue tendência: erra mais do que acerta."],
            ["Vela em suporte/resistência", "Martelo, martelo invertido, enforcado, estrela cadente, engolfo, harami e outras velas de reversão num nível já testado, a favor da tendência."],
          ]}
        />

        <h4>Pré-visualização e botões</h4>
        <Defs
          items={[
            ["Pré-visualização (15m)", "Mostra, antes de salvar, quantos padrões passariam com os ajustes atuais (espera você parar de digitar)."],
            [
              "Senha de administrador (ADMIN_TOKEN)",
              "Digite a senha criada no Worker. Ela fica só na memória desta aba e nunca é gravada no navegador.",
            ],
            [<Btn key="s">Salvar configurações</Btn>, "Fica ativo quando há mudança, os campos estão válidos e a senha foi digitada (Enter também salva). Desativado, mostra embaixo o motivo. O robô aplica em até 1 minuto."],
            [<Btn key="d">Descartar</Btn>, "Aparece quando há mudança não salva; volta ao que está gravado."],
            ["Mensagem verde", "“Salvo.” — deu certo."],
            ["Mensagem vermelha", "Lista o que está errado (senha incorreta, sem conexão, valor fora do limite etc.). Nada é salvo pela metade e o botão nunca fica preso em “Salvando…”."],
            ["“edição desligada no Worker”", "O Worker não tem ADMIN_TOKEN (ou ele é igual ao INGEST_TOKEN). Veja a seção “Senhas”."],
          ]}
        />
      </>
    ),
  },
  {
    id: "robo-sinais",
    group: "Telas e botões",
    title: "Sinais e histórico do robô",
    keywords: "modo papel testnet real elegibilidade operacoes posicao rejeicao porque nao entrou",
    body: (
      <>
        <Defs
          items={[
            [
              "Modo",
              <>
                <strong>PAPEL</strong> (simulado, nenhuma ordem), <strong style={{ color: "var(--accent)" }}>TESTNET</strong> (dinheiro de teste) ou{" "}
                <strong style={{ color: "var(--bearish)" }}>REAL</strong> (dinheiro real, em vermelho).
              </>,
            ],
            ["iniciado em / posição aberta", "Quando o robô ligou e se há posição aberta agora."],
          ]}
        />
        <h4>Elegibilidade (backtest com dados reais)</h4>
        <p>
          Ao iniciar e a cada 24h, o robô testa cada estratégia no histórico. Só opera combinações aprovadas na parte final do período (validação): ≥ 30
          operações, profit factor ≥ 1,10, resultado positivo nas duas metades e limite inferior de confiança acima de zero.
          Por fim, desconta a sorte de testar muitas combinações (correção de Benjamini-Hochberg, 10%): uma combinação boa isoladamente pode ser reprovada
          aqui. Por isso é normal, e honesto, haver períodos com nenhuma aprovada.
        </p>
        <h4>Medir o que cada sinal teria dado (teste em frente)</h4>
        <p>
          Em “Sinais catalogados no período”, o botão <Btn>Medir o que cada sinal teria dado</Btn> usa velas reais da Binance para calcular o resultado de
          todos os sinais registrados, inclusive os que o robô não operou. Serve para ver se uma estratégia funciona daqui para a frente e se a reprovação no
          backtest está ajudando. Conclua só com 300 operações encerradas por estratégia; antes disso o painel mostra “cedo demais”.
        </p>
        <Table
          head={["Coluna", "O que significa"]}
          rows={[
            ["Ativo · TF", "Ativo e tempo gráfico."],
            ["Estratégia", "Nome da estratégia testada."],
            ["Validação n", "Operações no período de validação."],
            ["Acerto", "Porcentagem de operações vencedoras."],
            ["PF", "Profit factor: total ganho ÷ total perdido. Acima de 1 = lucrou."],
            ["E[R]", "Resultado médio por operação, em R."],
            ["E[R] mín. 90%", "Estimativa pessimista do E[R]. Acima de zero = improvável que seja só sorte."],
            ["Situação", "“Liberada” (verde) ou o motivo da reprovação."],
          ]}
        />
        <h4>Sinais recentes, Operações e “Por que o robô não entrou”</h4>
        <Defs
          items={[
            ["Sinais recentes", "Sinais das estratégias com ref/stop/alvo e se eram elegíveis (só elegíveis são operados)."],
            ["Operações", "Entradas e saídas com resultado em USDT e em R (verde = ganho, vermelho = perda)."],
            [
              "Por que o robô não entrou",
              "Motivos de recusa: limite de operações do dia, pausa após perda, perda diária atingida, já há posição aberta, freio de emergência etc.",
            ],
          ]}
        />
      </>
    ),
  },
  {
    id: "volume-profile",
    group: "Telas e botões",
    title: "Volume Profile, Order Flow e Eventos",
    keywords: "tabela niveis buy sell close delta acumulado absorption exhaustion bos choch",
    body: (
      <>
        <h4>Volume Profile</h4>
        <p>
          As 8 faixas de preço com mais volume na última hora. <strong>Compra</strong> (verde) = compras agressivas; <strong>Venda</strong> (vermelho) =
          vendas agressivas. A linha de cima mostra quantos negócios reais entraram e o POC/VAH/VAL.
        </p>
        <h4>Order Flow (minuto a minuto)</h4>
        <p>
          Últimos 8 minutos fechados, do mais novo para o mais antigo: horário, fechamento, Delta do minuto e Delta acumulado. Delta acumulado
          subindo com preço subindo = movimento sustentado por compradores.
        </p>
        <h4>Eventos</h4>
        <Defs
          items={[
            ["Possível absorção (compradora/vendedora)", "Hipótese: muita agressão de um lado sem o preço andar — o outro lado pode estar absorvendo."],
            ["Possível exaustão (da alta/da baixa)", "Hipótese: movimento forte que está perdendo força minuto a minuto."],
            ["BOS", "Rompimento de estrutura que confirma a direção atual."],
            ["CHOCH", "Primeiro sinal de possível mudança de direção."],
          ]}
        />
        <p>“Nenhum evento” é uma leitura válida: as condições simplesmente não aconteceram.</p>
      </>
    ),
  },
  {
    id: "backtest",
    group: "Telas e botões",
    title: "Backtesting (botão Calcular)",
    keywords: "calcular backtest horizonte win rate retorno medio profit factor 24h",
    body: (
      <>
        <p>
          O botão <Btn>Calcular backtest (últimas 24h de sinais)</Btn> mede o que o preço fez depois de cada Confluence Score gravado nas últimas 24
          horas. O Worker grava esses sinais sozinho, uma vez por minuto, sempre com a mesma configuração — não depende de alguém estar com o painel
          aberto. Os retornos já descontam 0,14% de custos, e sinais que se sobrepõem a um anterior não contam de novo.
        </p>
        <Table
          head={["Coluna", "O que significa"]}
          rows={[
            ["Horizonte", "Quantos minutos depois do sinal o resultado foi medido."],
            ["Amostra", "Quantos sinais independentes puderam ser avaliados."],
            ["Win Rate", "Porcentagem com resultado positivo DEPOIS dos custos (com n ao lado)."],
            ["Retorno médio (líquido)", "Variação média do preço depois do sinal, já descontados os custos."],
            ["Profit Factor", "Soma dos ganhos ÷ soma das perdas. “∞ (sem perdas)” quando nenhuma operação perdeu."],
          ]}
        />
        <Note>Este backtest é sobre o Confluence Score. O backtest do robô (estratégias) aparece em “Sinais e histórico do robô → Elegibilidade”.</Note>
      </>
    ),
  },

  // ───────────────────────────── Robô ─────────────────────────────
  {
    id: "modos",
    group: "Robô",
    title: "Modos: papel, testnet e real",
    keywords: "paper testnet live dinheiro real simulado trading_mode live_trading_confirm",
    body: (
      <>
        <Table
          head={["Modo", "O que acontece", "Quando usar"]}
          rows={[
            [<C key="p">paper</C>, "CONTA DEMO: preços e livro de ofertas reais, saldo virtual que continua entre reinícios, taxas, funding e margem simulados. Nenhuma ordem enviada.", "Padrão e sempre primeiro (1–2 semanas)."],
            [<C key="t">testnet</C>, "Ordens reais na Binance de teste, com dinheiro fictício.", "Depois do papel (4–8 semanas)."],
            [<C key="l">live</C>, "Ordens reais com dinheiro real.", "Só se a testnet confirmar o histórico."],
          ]}
        />
        <p>
          <strong>Trocar de modo pelo aplicativo:</strong> na barra de controle (topo do painel), linha <strong>Modo</strong>, toque em Paper,
          Testnet ou Real, informe a senha de administrador e confirme. O robô <strong>nunca troca sozinho</strong>: o seletor só funciona com{" "}
          <strong>PARAR TUDO</strong> ativo. Sequência: PARAR TUDO → escolher o modo → <strong>Religar tudo</strong> (volta pausado) → <strong>Liberar</strong>.
          A linha <strong>Trabalhando agora</strong> mostra em qual modo ele está de fato. Sem escolha, o modo é sempre Paper (<C>TRADING_MODE</C> deixou de escolher o modo).
        </p>
        <Note kind="warn">
          O aplicativo escolhe o modo, mas nunca concede acesso a dinheiro: para Testnet e Real o Railway precisa ter as chaves, e para o Real também{" "}
          <C>LIVE_TRADING_CONFIRM=EU_ENTENDO_QUE_E_DINHEIRO_REAL</C>. Sem isso o robô recusa a troca, continua no modo atual e a barra explica o
          motivo. O Real sempre entra <strong>pausado</strong> (você digita REAL para confirmar e depois usa Liberar). A troca também espera se
          houver posição aberta: PARAR TUDO fecha as posições do robô antes de largar a conta.
        </Note>
        <p>Chaves no Railway: Testnet → <C>BINANCE_TESTNET_API_KEY</C> / <C>BINANCE_TESTNET_API_SECRET</C>; Real → <C>BINANCE_API_KEY</C> / <C>BINANCE_API_SECRET</C> (a chave da testnet nunca é usada no Real).</p>
        <strong>Como trocar de modo (vale para os três)</strong>
        <ol>
          <li>No aplicativo: barra de controle → Modo → escolha o modo e confirme (o jeito mais simples).</li>
          <li>As chaves do modo (listas abaixo) ficam no Railway; quem escolhe o modo é sempre você, no aplicativo.</li>
          <li>
            Confirme em “Trabalhando agora” e no log do Railway: <C>Bot iniciado em modo …</C>.
          </li>
        </ol>
        <strong>Papel (simulado) — comece aqui</strong>
        <ol>
          <li>
            Variáveis: <C>BOT_ENABLED=true</C> e <C>TRADING_MODE=paper</C>. Não precisa de chave da Binance.
          </li>
          <li>Deixe rodando 1–2 semanas. As operações aparecem em “Sinais e histórico do robô” e o card “Conta demo” mostra patrimônio, taxas, funding e margem. O saldo inicial é <C>PAPER_START_BALANCE</C>; para recomeçar use “Zerar conta demo” (só com PARAR TUDO). Limites: sem fila de ordens nem latência real, liquidação aproximada e funding calculado com o preço do candle.</li>
          <li>Ative os avisos (seção “Avisos”) para ver os sinais no celular. Nada é enviado à Binance.</li>
          <li>Só avance se o robô tiver operado, os resultados fizerem sentido e as travas aparecerem funcionando.</li>
        </ol>
        <strong>Testnet (dinheiro de teste)</strong>
        <ol>
          <li>Na Binance, abra o Demo Trading de Futuros e gere uma API Key e um Secret lá (diferentes das chaves reais).</li>
          <li>Conta em One-way Mode (Preferências → Modo de Posição).</li>
          <li>
            Railway: <C>BINANCE_TESTNET_API_KEY</C> e <C>BINANCE_TESTNET_API_SECRET</C> (e escolha Testnet no aplicativo ou use{" "}
            <C>TRADING_MODE=testnet</C>). Para operar os sinais da memória, também{" "}
            <C>PATTERN_TRADING_ALLOWED=true</C> e, no painel, “O robô também opera esses sinais”.
          </li>
          <li>Confira na Binance de teste: cada entrada precisa aparecer com o stop e o alvo, e o fechamento registrado no painel.</li>
          <li>Acompanhe 4–8 semanas e compare com o histórico antes de pensar em dinheiro real.</li>
        </ol>
        <strong>Real (dinheiro de verdade)</strong>
        <ol>
          <li>Pré-requisito: testnet funcionando sem surpresas e os avisos (Telegram/WhatsApp/celular) já testados.</li>
          <li>Crie uma sub-conta só para o robô, com pouco dinheiro. Chave só com “Enable Reading” e “Enable Futures”, SEM saque, restrita ao IP do Railway.</li>
          <li>
            Railway: <C>BINANCE_API_KEY</C>, <C>BINANCE_API_SECRET</C> e{" "}
            <C>LIVE_TRADING_CONFIRM=EU_ENTENDO_QUE_E_DINHEIRO_REAL</C>; depois escolha Real no aplicativo (ou use <C>TRADING_MODE=live</C>).
          </li>
          <li>Antes de deixar sozinho, teste os botões Pausar e EMERGÊNCIA no painel e veja “robô confirmou às …”.</li>
          <li>
            Se você fechar o aplicativo, depois de {"~"}5 minutos o robô avisa em vermelho (Telegram, WhatsApp e celular) e repete a cada 6 horas,
            além de avisar cada abertura/fechamento de operação.
          </li>
          <li>
            Para voltar ao papel: acione EMERGÊNCIA, escolha Paper no aplicativo e confira na Binance se não sobrou posição (posições abertas
            ficam protegidas pelo stop, mas só são fechadas por você ou por um novo comando).
          </li>
        </ol>
      </>
    ),
  },
  {
    id: "avisos-robo",
    group: "Robô",
    title: "Avisos: Telegram, WhatsApp e notificação no celular",
    keywords: "aviso notificacao telegram whatsapp celular push sinal laranja vermelho icone conta real app fechado vapid callmebot",
    body: (
      <>
        <p>
          O robô avisa sozinho, sem você abrir o painel. <strong>🟠 Laranja</strong> = sinal novo no tempo gráfico de 15 minutos (padrão), uma vez por
          candle, só sinais validados. <strong>🔴 Vermelho</strong> = alerta crítico em qualquer modo e, em <strong>conta real com o aplicativo fechado</strong>,
          cada abertura/fechamento de operação, mais um aviso quando você sai do app e um lembrete a cada 6 horas.
        </p>
        <Note kind="warn">
          O ícone da tela inicial do celular não muda de cor por si só (nenhum navegador permite). O que fica laranja/vermelho é o ícone da notificação, o
          da aba do navegador e a marca no ícone do app instalado.
        </Note>
        <strong>Telegram (grátis e confiável)</strong>
        <ol>
          <li>No Telegram, converse com @BotFather, envie /newbot e guarde o token que ele devolver.</li>
          <li>Abra a conversa com o seu novo bot e envie “oi”.</li>
          <li>
            No navegador, abra <C>https://api.telegram.org/botSEU_TOKEN/getUpdates</C> e copie o número de <C>chat</C> → <C>id</C>.
          </li>
          <li>
            Railway: <C>TELEGRAM_BOT_TOKEN</C> e <C>TELEGRAM_CHAT_ID</C>.
          </li>
        </ol>
        <strong>WhatsApp</strong>
        <ul>
          <li>
            <strong>Simples (CallMeBot, uso pessoal):</strong> siga as instruções do CallMeBot para ativar o seu número e receber a apikey. Railway:{" "}
            <C>WHATSAPP_PROVIDER=callmebot</C>, <C>WHATSAPP_PHONE=5571999999999</C> (com DDI e DDD) e <C>WHATSAPP_APIKEY</C>. É um serviço de terceiros:
            o texto do aviso passa por ele.
          </li>
          <li>
            <strong>Oficial (Meta Cloud API):</strong> <C>WHATSAPP_PROVIDER=cloud</C>, <C>WHATSAPP_CLOUD_TOKEN</C>, <C>WHATSAPP_PHONE_NUMBER_ID</C> e{" "}
            <C>WHATSAPP_TO</C>. Mensagem livre só chega se você falou com o número nas últimas 24 h; fora disso é preciso um modelo aprovado
            (<C>WHATSAPP_TEMPLATE</C> com uma variável de corpo).
          </li>
        </ul>
        <strong>Notificação no celular e no computador</strong>
        <ol>
          <li>
            No PowerShell, na pasta <C>connector</C>: <C>npx.cmd web-push generate-vapid-keys</C>. São duas chaves; nenhuma é a sua senha.
          </li>
          <li>
            Railway: <C>VAPID_PUBLIC_KEY</C>, <C>VAPID_PRIVATE_KEY</C> e <C>VAPID_SUBJECT=https://painel-sinais-ba.pages.dev</C>.
          </li>
          <li>
            Na pasta <C>worker</C>: <C>npx.cmd wrangler secret put VAPID_PUBLIC_KEY</C>, com a chave pública.
          </li>
          <li>Abra o painel pelo app instalado (no iPhone, é obrigatório instalar primeiro), destrave e toque em “Ativar avisos”, na aba Ajustes.</li>
        </ol>
        <strong>Ajustes (Railway, opcionais)</strong>
        <Table
          head={["Variável", "Para que serve"]}
          rows={[
            [<C key="a">NOTIFY_INTERVALS</C>, "Tempos gráficos que geram aviso de sinal (padrão 15m; ex.: 15m,1h)."],
            [<C key="b">NOTIFY_UNVALIDATED</C>, "true também avisa sinais não validados, marcados como NÃO VALIDADO (padrão false)."],
            [<C key="c">NOTIFY_APP_ABSENT_MINUTES</C>, "Minutos sem o painel aberto para valer como “app fechado” (padrão 5)."],
          ]}
        />
        <p>Nenhum aviso é recomendação de investimento. No máximo 40 avisos por hora: acima disso o robô descarta, para um defeito nunca virar enxurrada de mensagens.</p>
      </>
    ),
  },
  {
    id: "travas",
    group: "Robô",
    title: "Travas de risco e freio de emergência",
    keywords: "risco alavancagem perda diaria kill switch parar desligar cooldown limite",
    body: (
      <>
        <p>São o TETO, só no Railway (variáveis do connector). O modelo escolhido no painel aperta mais, nunca passa daqui.</p>
        <Table
          head={["Variável", "Padrão", "Limite máximo", "O que faz"]}
          rows={[
            [<C key="1">RISK_PER_TRADE_PCT</C>, "1%", "2%", "Quanto do saldo pode ser perdido se o stop for atingido."],
            [<C key="2">MAX_LEVERAGE</C>, "1×", "1×", "Ignorada: o robô só usa o saldo livre da banca, nunca dinheiro emprestado."],
            [<C key="3">MAX_DAILY_LOSS_PCT</C>, "4%", "10%", "Ao perder isso no dia, o robô para até 00:00 UTC (21h em Brasília)."],
            [<C key="4">MAX_OPEN_POSITIONS</C>, "3", "—", "Posições abertas ao mesmo tempo."],
            [<C key="5">MAX_TRADES_PER_DAY</C>, "12", "—", "Operações por dia."],
            [<C key="6">COOLDOWN_AFTER_LOSS_MINUTES</C>, "30", "—", "Pausa depois de uma perda."],
            [<C key="7">BOT_KILL_SWITCH</C>, "false", "—", "true = bloqueia entradas novas imediatamente."],
          ]}
        />
        <Note kind="warn">
          <strong>Freio de emergência:</strong> no Railway, mude <C>BOT_KILL_SWITCH</C> para <C>true</C>. O robô para de abrir entradas. Stops e alvos já
          colocados continuam valendo na Binance. Para fechar uma posição na hora, use Abortar em Operações ao vivo ou o app da Binance.
        </Note>
        <p>
          Toda entrada recebe o stop de proteção imediatamente na Binance (ordem condicional com preço de marcação). Se o stop não puder ser colocado,
          o robô fecha a posição e gera alerta crítico. Se a rede cair no meio, a posição entra em <strong>vigilância</strong> (próxima seção).
        </p>
      </>
    ),
  },
  {
    id: "emergencia",
    group: "Robô",
    title: "Botões de emergência, desconectar e app instalado",
    keywords: "emergencia pausar parar bloquear desconectar conta binance computador desligado celular instalar icone pwa enquanto voce esteve fora",
    body: (
      <>
        <p>
          O robô roda no <strong>Railway</strong> (na nuvem), não no seu computador. Pode desligar o PC e o celular: ele continua observando o mercado e
          registrando tudo. Ao abrir o aplicativo de novo, o cartão <strong>“Enquanto você esteve fora”</strong> resume sinais, operações, resultado e
          alertas desde a sua última visita.
        </p>
        <Defs
          items={[
            ["Pausar", "Nenhuma entrada nova. Posições abertas seguem com stop e acompanhadas."],
            ["EMERGÊNCIA", "Bloqueia tudo e fecha a mercado as posições que o próprio robô abriu. Posições que você abriu à mão na Binance não são tocadas (só ficam com stop)."],
            ["Desconectar conta", "Faz a emergência e depois o robô para de usar a sua conta (nem saldo, nem ordens). Só observa o mercado. Para cortar de vez, apague também a chave em Binance → Gerenciamento de API."],
            [
              "PARAR TUDO",
              "Todos os robôs ligados ao painel fecham as posições que abriram, largam a conta, param de ler candles e de coletar o mercado e deixam de enviar dados ao Worker. Continuam consultando o painel por 1 minuto; depois disso PARAM de perguntar (para religar: Religar tudo e reiniciar o serviço no Railway, ou defina STOP_WAKE_MINUTES). A coleta fica com um buraco no período parado (nada é inventado).",
            ],
            ["Liberar / reconectar / religar tudo", "Religar tudo NÃO inicia o robô operando: ele volta pausado (em qualquer modo) até você usar Liberar. As travas de risco são as de sempre."],
          ]}
        />
        <p>
          Todo botão pede a senha de administrador (<C>ADMIN_TOKEN</C>). O comando fica salvo no Worker e o robô lê a cada ~10 segundos; a barra mostra
          “robô confirmou às …” quando ele obedeceu. Se o Worker ficar fora do ar, o robô mantém o último estado (se estava em emergência, continua).
        </p>
        <Note kind="warn">
          Em emergência real, o app da Binance continua sendo o caminho mais direto para fechar qualquer posição. Estes botões garantem que o robô
          pare e não abra nada novo.
        </Note>
        <p>
          <strong>Instalar o app:</strong> no computador (Chrome/Edge) use o botão <strong>Instalar app</strong> no topo; no Android, “Instalar app” ou
          “Adicionar à tela inicial”; no iPhone/iPad, Compartilhar → “Adicionar à Tela de Início”. O ícone abre o painel em janela própria.
        </p>
      </>
    ),
  },
  {
    id: "grafico-entrada-manual",
    group: "Robô",
    title: "Gráfico de velas, entrada manual e modo claro",
    keywords: "grafico velas candle entrada manual paper demo onde entrar stop alvo modo claro escuro tema",
    body: (
      <>
        <p>
          <strong>Gráfico de velas:</strong> sempre dados oficiais da Binance Futures. (1) WebSocket da Binance com vela + <strong>cada negócio</strong>{" "}
          no instante em que acontece (selo “● AO VIVO · Binance · cada negócio”); a tela redesenha a cada quadro (~16 ms) e mostra quantas
          atualizações/s chegam e o atraso aproximado. Reconecta na hora se cair. (2) Sem WebSocket: REST da Binance em sequência, ~4 vezes por
          segundo — o máximo seguro (mais rápido a Binance bloqueia o IP); sem acesso direto, pela ponte do Worker a cada 5 s. (3) Sem resposta:
          gráfico vazio, “Binance sem resposta · Carregando…” e nova tentativa a cada 10 s. Os triângulos <strong>▲/▼</strong> são entradas compradas/vendidas (do robô ou manuais) e os losangos{" "}
          <strong>◆/◇</strong> são saídas no lucro/prejuízo. Com posição aberta aparecem entrada, stop e alvo. Quando uma estratégia dispara num candle
          recém-fechado, a faixa <strong>ENTRAR / stop / alvo</strong> mostra “onde entrar”; se o sinal não passou no backtest de elegibilidade, o
          robô não opera e a faixa é só informativa. Não é recomendação.
        </p>
        <p>
          <strong>Entrada manual (só Paper):</strong> escolha Comprar ou Vender, o tempo (5 min, 15 min ou 1 hora), o valor da posição em USDT e informe a
          senha de administrador. O robô executa na conta demo com o livro de ofertas, taxas e funding reais e responde na lista abaixo do formulário.
          Stop = 1,5× ATR do tempo escolhido; alvo = 2× o risco; a posição fecha por stop, alvo ou tempo máximo. Funciona com o robô pausado; é
          recusada em emergência, conta desconectada ou PARAR TUDO. Um pedido que o robô não atender em 2 minutos expira e nada é executado. Nunca
          envia ordem à Binance.
        </p>
        <p>
          <strong>Modo claro:</strong> botão “☀ Modo claro / ☾ Modo escuro” no topo. A escolha fica guardada neste navegador; o padrão é escuro.
        </p>
      </>
    ),
  },
  {
    id: "comprar-vender",
    group: "Robô",
    title: "Comprar / Vender, destravar e vela em movimento",
    keywords: "comprar vender long short destravar senha 30 minutos pre-sinal vela em movimento valor horario iniciar finalizar catalogo",
    body: (
      <>
        <Defs
          items={[
            ["COMPRAR (LONG)", "Você ganha se o preço SUBIR depois da entrada; perde se cair."],
            ["VENDER (SHORT)", "Você ganha se o preço CAIR depois da entrada; perde se subir (nos futuros dá para vender sem ter a moeda)."],
          ]}
        />
        <p>
          Os botões ficam logo abaixo do gráfico e funcionam com <strong>1 clique</strong> depois de <strong>🔒 Destravar (30 min)</strong>: a senha
          de administrador é conferida uma vez e fica só na memória da aba. Passados 30 minutos o painel trava sozinho; destrave de novo quando
          quiser (ou “Travar agora”). O valor da posição começa em <strong>0</strong> — informe o valor antes de operar. Quando há pré-sinal ou
          sinal, o botão correspondente fica destacado (“sinal agora”). O tempo da operação é o do gráfico (5 min, 15 min ou 1 h). Com posição aberta
          aparece a linha da posição com o resultado ao vivo e o botão <strong>■ Fechar posição</strong> (saída manual a mercado).
        </p>
        <p>
          <strong>Robô manual: catalogar e agendar</strong> (abaixo do gráfico): (1) <strong>Catalogar</strong> baixa as velas reais da Binance
          dos últimos 7–60 dias e mede, para cada horário (Brasília), quantas vezes entrar na abertura e sair no fechamento da vela deu lucro já
          descontando 0,14% de custos; (2) escolha a data e o período e <strong>Copiar lista</strong> (ou “Colar no agendador”); (3) cole a lista
          (aceita também formatos como <C>M15;BTCUSDT;14:30;CALL</C> ou <C>14:30 COMPRA</C>), informe o valor e <strong>Agendar</strong>. O robô
          no Railway entra no horário, mesmo com o painel fechado, e sai no fechamento da vela (ou só por stop/alvo, se desmarcar). A agenda
          mostra o que falta e permite cancelar. Horário bom no passado não garante o futuro: muitos horários testados ⇒ alguns passam por acaso.
        </p>
        <p>
          <strong>Vela em movimento:</strong> com 5 e 10 min da vela de 15 min (20 e 40 min da de 1 h) o robô monta a vela parcial com as velas
          de 1 min reais e roda as estratégias. Se disparar, aparece o <strong>pré-sinal</strong> no gráfico e acima dos botões. O robô, no
          Railway, testa essa entrada antecipada no histórico real de 1 min (60 dias, mesmos critérios do backtest) e mostra o resultado em
          “Sinais e histórico do robô”. Ele só entra antes do fechamento nas combinações aprovadas E com a opção ligada; nas demais é só aviso.
        </p>
        <p>
          <strong>Sinais e histórico do robô:</strong> o catálogo lista os sinais do período (hoje, 7, 30 dias ou
          datas) com o que o robô fez e o resultado real.
        </p>
        <p>
          <strong>Comparação de preço:</strong> antes de entrar o robô compara o preço atual com o do sinal — se já andou mais de 0,3R a favor
          (entrada atrasada) ou 0,5R contra, não entra. Na saída ele compara o executado com o stop/alvo e mostra o escorregamento em
          “Tempos medidos”.
        </p>
      </>
    ),
  },
  {
    id: "robo-operacao",
    group: "Robô",
    title: "Modelos, valor das entradas e horário",
    keywords: "conservador moderado agressivo valor entrada horario ligar desligar programar banca emprestimo cartao",
    body: (
      <>
        <Table
          head={["", "Conservador", "Moderado", "Agressivo"]}
          rows={[
            ["Risco por operação", "0,25% da banca", "0,5%", "1%"],
            ["Para no dia ao perder", "1%", "2%", "4%"],
            ["Abertas ao mesmo tempo", "1", "2", "3"],
            ["Operações por dia", "3", "6", "12"],
            ["Pausa após perda", "120 min", "60 min", "30 min"],
          ]}
        />
        <p>
          O agressivo arrisca mais dinheiro; não acerta mais. Os três só operam o que passou no backtest. Uma posição por par: para ter 2 ou 3 abertas,
          inclua mais moedas em <strong>Moedas que o robô opera</strong>. A troca vale em alguns minutos; moeda com operação aberta só sai depois que ela fecha.
        </p>
        <p>
          <strong>IAs:</strong> com chave configurada, cada sinal das regras é estudado pelas IAs (tendência, suporte e resistência, tipo de vela, médias, RSI, ATR e
          volume) e o robô só entra se todas que responderem aprovarem. Se nenhuma responder, ele não entra. As entradas manuais e o Programador não passam pelas IAs.
        </p>
        <p>
          <strong>Valor de cada entrada:</strong> é um teto em USDT; 0 = só sinaliza. <strong>Só a banca:</strong> a posição nunca passa do saldo livre
          (1×, margem isolada). O robô não tem função de empréstimo, compra ou cartão. No modo Real, ele recusa a chave da Binance que permita saque ou margem.
        </p>
        <p>
          <strong>Horário:</strong> entre “Liga às” e “Desliga às” (Brasília) ele pode abrir operações. Marcando a opção, ao desligar ele fecha as que abriu; as
          manuais seguem com stop. <strong>Desligar robô</strong> fecha tudo o que ele abriu e sai da conta da Binance.
        </p>
      </>
    ),
  },
  {
    id: "operacoes-ao-vivo",
    group: "Robô",
    title: "Operações ao vivo e abortar",
    keywords: "ao vivo andamento resultado abortar fechar operacao individual todas coletiva",
    body: (
      <>
        <p>
          O resultado é o que sobraria se saísse agora: preço real de saída da Binance (lido 1 vez por segundo), menos as taxas de entrada e saída. O funding
          não entra nessa conta.
        </p>
        <p>
          <strong>Abortar</strong> fecha uma operação a mercado; <strong>Abortar todas</strong> fecha todas as do robô. Vale nos três modos, pede confirmação e o
          painel destravado. O robô recebe em cerca de 2 segundos com o painel aberto. Se ele estiver fora do ar, feche na Binance.
        </p>
      </>
    ),
  },
  {
    id: "sinal-proxima-vela",
    group: "Robô",
    title: "Sinal da próxima vela (para entrar à mão na Binance)",
    keywords: "sinal comprar vender proxima vela manual binance site aguarde prepare entrar agora",
    body: (
      <>
        <Table
          head={["Na tela", "O que fazer"]}
          rows={[
            ["AGUARDE", "Não há entrada."],
            ["PREPARE-SE", "A vela ainda não fechou e pode mudar. Não entre ainda."],
            ["ESPERE: IAs analisando", "A vela fechou e as IAs estão estudando. Leva até 1 minuto."],
            ["▲ COMPRAR / ▼ VENDER AGORA", "Entrada liberada na vela que acabou de abrir, com stop e alvo."],
            ["NÃO ENTRE MAIS", "O preço já saiu do ponto. Espere o próximo sinal."],
            ["SEM SINAL", "O robô não está respondendo. Não use esta tela para entrar."],
          ]}
        />
        <p>
          O sinal também aparece no título da aba e nos avisos do celular. Com a aba escondida, o navegador pode atrasar a atualização em até 1 minuto: deixe
          o painel e a Binance em janelas lado a lado.
        </p>
      </>
    ),
  },
  {
    id: "leitor-ia",
    group: "Robô",
    title: "Leitor de mercado com IA (Gemini e ChatGPT)",
    keywords: "ia inteligencia artificial claude chatgpt openai leitor mercado pares segundo plano sinal proxima vela suporte resistencia martelo",
    body: (
      <>
        <p>
          <strong>Ler o mercado agora</strong> pede ao robô no Railway que leia a Binance Futures inteira. Funciona com o painel fechado, até você
          clicar em Parar leitor ou PARAR TUDO.
        </p>
        <ol>
          <li>Separa os pares mais negociados (cripto e também ouro, petróleo e outros que a Binance lista) e calcula tendência, RSI, suporte, resistência e custo.</li>
          <li>As IAs escolhem até 8 pares para acompanhar. A escolha é refeita a cada 6 horas ou quando você clica de novo.</li>
          <li>A cada vela fechada, as regras do robô procuram uma entrada nesses pares: vela de reversão em suporte ou resistência primeiro, depois as outras estratégias.</li>
          <li>Achando uma, as IAs recebem as velas reais dos dois tempos e dizem se concordam. O sinal só sai quando todas as que responderam concordam com certeza. O Leitor não consulta a Claude.</li>
        </ol>
        <p>
          O sinal aparece no painel e chega pelos avisos do celular, Telegram ou WhatsApp. O robô não opera esse sinal: a decisão é sua. A
          <strong> nota</strong> de cada par mede custo, tendência e liquidez, não chance de acerto.
        </p>
        <p>
          <strong>As IAs acertam?</strong> Ninguém sabe antes de medir. Confirmados e recusados ficam gravados antes de o resultado existir; em Sinais
          catalogados, “Medir o que cada sinal teria dado” compara os dois com velas reais. A conclusão só sai com 300 operações encerradas.
        </p>
      </>
    ),
  },
  {
    id: "programador-entrada",
    group: "Robô",
    title: "Programador de entrada pela seta (contagem regressiva)",
    keywords: "programador entrada automatica seta contagem regressiva ultimo instante milissegundo autorizado desativar 5 minutos m5",
    body: (
      <>
        <p>
          Fica logo abaixo dos botões Comprar/Vender (modo Paper, conta demo). <strong>▶ Ativar programador</strong> usa o tempo do gráfico
          (<strong>5 min</strong>, 15 min ou 1 h), o <strong>Valor (USDT)</strong> e a tolerância da barra. A partir daí, a cada vela:
        </p>
        <ol>
          <li>A contagem regressiva (minutos:segundos.milésimos, no relógio da Binance) mostra quanto falta para a vela fechar.</li>
          <li>~20 s antes aparece a <strong>prévia da seta</strong> (▲ compra, ▼ venda ou sem seta). É só aviso.</li>
          <li>
            No <strong>último instante</strong> — o tempo de uma leitura da Binance antes do fechamento, medido de verdade (em geral dezenas de
            milissegundos) — o robô no Railway lê a vela que está terminando e roda as estratégias do aplicativo com o preço daquele momento.
          </li>
          <li>
            Só <strong>entra</strong> se houver seta, sem conflito (compra e venda ao mesmo tempo) e — com “Só estratégias aprovadas” ligado
            (recomendado) — se a estratégia passou no teste com histórico real. Entra na direção da seta na abertura da vela seguinte. Se o preço
            andar contra além da tolerância entre a decisão e a execução, não entra.
          </li>
          <li>Com “Sair no fim da vela”, fecha 2 s antes do fechamento da vela de entrada; sempre com stop (1,5× ATR) e alvo (2× o risco).</li>
        </ol>
        <p>
          Repete em toda vela até você clicar <strong>■ Desativar programador</strong>. Uma posição por vez: com posição aberta, aquela vela é
          pulada. O robô <strong>pausado</strong> conta mas não entra (use Ligar robô). <strong>PARAR TUDO</strong>, emergência e Desconectar
          conta desativam o programador — depois disso, só você ativa de novo. Funciona com o painel fechado (quem decide é o robô). Cada decisão
          aparece em “Últimas decisões do robô”, com quantos milissegundos antes do fim da vela ela saiu. Não existe garantia de lucro.
        </p>
      </>
    ),
  },
  {
    id: "tempos-e-atrasos",
    group: "Robô",
    title: "Tempos da Binance e compensação de atrasos",
    keywords: "latencia atraso tempo vela fechamento ordem execucao slippage spread tolerancia preco clique",
    body: (
      <>
        <p>
          O robô mede, o tempo todo, quanto demora cada etapa: a <strong>vela fechar na Binance → o robô decidir</strong>, o{" "}
          <strong>negócio acontecer → chegar ao robô</strong>, a <strong>ordem ir e voltar</strong> (Testnet/Real) ou a consulta ao livro (Paper)
          e o <strong>preço executado pior que o da decisão</strong>. O painel mostra também o atraso <strong>Binance → sua tela</strong>. Tudo em
          “Tempos medidos”, abaixo do gráfico (típico = p50, pior caso = p95).
        </p>
        <p>
          Antes de CADA entrada — do robô e manual, em Paper, Testnet e Real — o robô calcula: taxa (0,05% por lado) + meio spread + quanto o preço
          pode andar no pior caso durante esses tempos. Se isso comer mais da metade do alvo, <strong>não entra</strong> (“Sem lucro depois dos
          atrasos”). O tamanho da posição também desconta esse custo. Quando a saída pode escorregar mais do que o backtest supõe, o{" "}
          <strong>alvo é antecipado</strong> para executar antes do preço voltar.
        </p>
        <p>
          O ciclo do robô roda ~1,2 s depois de cada fechamento de vela (antes podia levar até 20 s). Com o painel aberto, a entrada manual é lida
          a cada 2 s. Na entrada manual, o preço que você vê vai junto: se o mercado andar contra você mais que a <strong>tolerância</strong> até
          executar, a ordem é recusada.
        </p>
        <Note kind="warn">
          Isso reduz o custo dos atrasos e evita entradas que já nascem sem lucro, mas <strong>não garante lucro</strong>: o preço pode andar mais
          que o pior caso medido. Entrar no meio da vela (antes de ela fechar) só será ligado para operar depois de validado no histórico real.
        </Note>
      </>
    ),
  },
  {
    id: "vigilancia",
    group: "Robô",
    title: "Vigilância de posições (proteção contra falhas)",
    keywords: "guardiao stop sumiu rede caiu reinicio orphan posicao sem dono emergencia",
    body: (
      <>
        <p>
          Regra de ouro: <strong>nenhuma posição pode ficar sem stop</strong>. Sempre que o robô não tem certeza do estado de um símbolo, ele o coloca
          em vigilância e, a cada ciclo (~20 s):
        </p>
        <ol>
          <li>lê a posição real na Binance;</li>
          <li>
            se houver posição sem stop, coloca o stop (o original da operação ou, para posição de origem desconhecida, um stop de emergência a{" "}
            <C>ORPHAN_STOP_PCT</C> — padrão 2% — da entrada);
          </li>
          <li>
            se o stop for impossível (preço já passou do gatilho) numa operação do <strong>próprio robô</strong>, fecha a mercado; numa posição
            aberta por você, o robô <strong>nunca</strong> fecha — dá alerta crítico para você agir;
          </li>
          <li>se a posição for do próprio robô (reconhecida pelos ids das ordens), volta a ser gerenciada normalmente, inclusive após reinício;</li>
          <li>só libera o símbolo depois de confirmar 3 vezes seguidas que ele está zerado e sem ordens pendentes, e contabiliza o resultado real.</li>
        </ol>
        <Table
          head={["Situação", "O que o robô faz"]}
          rows={[
            ["Internet caiu logo após a entrada", "Vigia, coloca o stop quando a conexão volta e assume a posição."],
            ["Binance demorou a mostrar a posição", "Não cancela o stop; confirma nos ciclos seguintes."],
            ["Robô reiniciado com posição aberta", "Reconhece a própria posição pelos ids e continua gerenciando."],
            ["Posição aberta por você no app", "Garante um stop, conta no limite de posições e bloqueia o símbolo até ela fechar."],
            ["Stop editado por você no app", "Aceita como proteção (não duplica)."],
            ["Alvo não colocado na entrada", "Tenta de novo a cada ciclo."],
          ]}
        />
        <Note kind="warn">Ao desligar ou atualizar o connector, o robô espera o ciclo em andamento terminar — nunca para entre a ordem e o stop.</Note>
      </>
    ),
  },
  {
    id: "memoria-como",
    group: "Robô",
    title: "Como a memória de padrões aprende",
    keywords: "aprender historico repetir wilson confianca filtro amostra 70 90",
    body: (
      <>
        <ol>
          <li>
            Ao iniciar, baixa <strong>180 dias</strong> de velas reais (<C>PATTERN_HISTORY_DAYS</C>, de 30 a 365) e mede cada padrão que já aconteceu.
          </li>
          <li>
            A cada candle fechado, detecta os padrões novos e grava a ocorrência com o contexto dos indicadores. O stop fica além do extremo do padrão e
            a no mínimo 1,2 ATR ou 0,6% do preço (o que for maior) — para as taxas não dominarem. O mesmo padrão repetido a menos de 3 candles não vira
            nova amostra.
          </li>
          <li>
            Depois que a operação hipotética termina, grava o resultado real (até onde o preço foi antes do stop). Só conta como acerto se o alvo foi
            atingido <strong>e</strong> o resultado depois das taxas foi positivo.
          </li>
          <li>
            Quando um padrão se repete, só dá sinal se passar em <strong>quatro testes</strong>:
            <ul>
              <li>amostra ≥ amostra mínima;</li>
              <li>acerto ≥ acerto mínimo;</li>
              <li>
                mínimo provável (Wilson, 95%) da taxa <strong>ajustada</strong> acima do empate — a taxa ajustada puxa o acerto da combinação para a
                média do mesmo padrão em todos os contextos, desfazendo a “sorte” de escolher a melhor entre centenas de combinações;
              </li>
              <li>resultado médio positivo depois dos custos.</li>
            </ul>
          </li>
          <li>
            Para o robô <strong>operar</strong> esses sinais, o walk-forward (simulação que só usa o passado) precisa aprovar o par hoje <em>e</em> também
            “7 e 14 dias atrás” — aprovação estável, não um momento de sorte. Sem isso, o sinal aparece com a etiqueta “não validado”.
          </li>
        </ol>
        <Note>
          Como o resultado guardado é “até onde o preço foi antes do stop”, o mesmo histórico responde a qualquer alvo: mudar o alvo no painel
          recalcula tudo na hora, sem esperar novos dados.
        </Note>
      </>
    ),
  },

  // ───────────────────────────── Conceitos ─────────────────────────────
  {
    id: "glossario",
    group: "Conceitos",
    title: "Glossário",
    keywords: "o que e significado termo r expectancia wilson empate profit factor funding atr ema rsi stop alvo",
    body: (
      <Defs
        items={[
          ["R", "Unidade de risco: a distância até o stop. Ganhar 1R = ganhar o mesmo que se arriscou; perder 1R = stop atingido."],
          ["E[R] / resultado médio", "Quanto cada operação rende em média, em R, já descontando custos. Positivo = sistema lucrativo na amostra."],
          ["Acerto / Win rate", "Porcentagem de operações que atingiram o alvo antes do stop COM resultado positivo depois das taxas."],
          ["Acerto ajustado", "Acerto da combinação puxado para a média do mesmo padrão (20 ocorrências “fictícias” na média). Mais honesto que o observado."],
          ["n / amostra", "Quantas vezes algo aconteceu. Acerto com n pequeno quase sempre é sorte."],
          ["Mínimo provável (Wilson 95%)", "Versão pessimista do acerto. 7 acertos em 10 (70%) dá um mínimo provável de ~44%; com 70 em 100, perto de 62%."],
          ["Empate", "Acerto necessário para não ganhar nem perder com determinado alvo, já com custos (taxas ≈ 0,14% do preço ÷ distância do stop)."],
          ["Profit factor (PF)", "Total ganho ÷ total perdido. 1,10 = ganhou 10% a mais do que perdeu."],
          ["Walk-forward", "Teste em que o sistema só usa o passado para decidir cada momento — simula o uso real."],
          ["Stop", "Ordem que encerra a operação com perda limitada."],
          ["Alvo", "Preço onde a operação é encerrada com lucro."],
          ["Funding", "Taxa paga periodicamente (no BTCUSDT, a cada 8h) entre comprados e vendidos nos perpétuos. Muito alta = mercado muito comprado."],
          ["ATR", "Amplitude média dos candles; mede volatilidade."],
          ["EMA20 / EMA50", "Médias móveis exponenciais de 20 e 50 candles."],
          ["RSI", "Índice de força relativa (0–100). Abaixo de 30 = sobrevendido; acima de 70 = sobrecomprado."],
          ["Alavancagem", "Multiplica o tamanho da posição. Não muda o risco por operação (definido pelo stop), mas aproxima a liquidação."],
          ["Perpétuo USDⓈ-M", "Contrato futuro sem vencimento, com margem e resultado em USDT."],
          ["Slippage", "Diferença entre o preço esperado e o executado."],
          ["One-way Mode", "Modo da Binance com uma única posição por ativo (comprado OU vendido). O robô exige este modo."],
        ]}
      />
    ),
  },
  {
    id: "padroes-vela",
    group: "Conceitos",
    title: "Os 13 padrões de vela",
    keywords: "martelo engolfo doji estrela soldados corvos marubozu inside outside candlestick",
    body: (
      <>
        <p>
          As regras são fixas e escritas no código. O candle principal precisa ter amplitude de pelo menos 30% do ATR (velas minúsculas são ignoradas).
          A direção indicada é a leitura tradicional — se ela funciona neste mercado, quem decide é a memória, com dados reais.
        </p>
        <Table
          head={["Padrão", "Velas", "Leitura tradicional"]}
          rows={[
            ["Estrela da manhã", "3", "Queda, vela pequena, alta forte → possível reversão de alta."],
            ["Estrela da tarde", "3", "Alta, vela pequena, queda forte → possível reversão de baixa."],
            ["Três soldados brancos", "3", "Três altas seguidas e firmes → continuação de alta."],
            ["Três corvos negros", "3", "Três quedas seguidas e firmes → continuação de baixa."],
            ["Engolfo de alta", "2", "Vela de alta que cobre todo o corpo da anterior de baixa."],
            ["Engolfo de baixa", "2", "Vela de baixa que cobre todo o corpo da anterior de alta."],
            ["Outside bar", "2", "Vela que supera máxima e mínima da anterior; direção pelo fechamento."],
            ["Inside bar", "2", "Vela inteira dentro da anterior → indecisão (testada nas duas direções)."],
            ["Martelo", "1", "Pavio inferior longo, corpo no topo → rejeição de queda."],
            ["Estrela cadente", "1", "Pavio superior longo, corpo embaixo → rejeição de alta."],
            ["Marubozu de alta", "1", "Corpo grande de alta quase sem pavios → força compradora."],
            ["Marubozu de baixa", "1", "Corpo grande de baixa quase sem pavios → força vendedora."],
            ["Doji", "1", "Abertura ≈ fechamento → indecisão (testado nas duas direções)."],
          ]}
        />
        <p>Para cada direção, só o padrão mais específico do candle é contado (3 velas &gt; 2 velas &gt; 1 vela), para não contar a mesma vela duas vezes.</p>
      </>
    ),
  },
  {
    id: "mercado",
    group: "Conceitos",
    title: "Qual mercado operar",
    keywords: "melhor ativo produto btc eth spot futuros altcoin memecoin escolher",
    body: (
      <>
        <p>
          <strong>Recomendado: Futuros perpétuos USDⓈ-M, começando só com BTCUSDT</strong> (depois, se quiser, ETHUSDT).
        </p>
        <ul>
          <li>
            <strong>Liquidez</strong> é o que mais importa para um robô: spread baixo e pouco slippage fazem o stop e o alvo executarem perto do planejado.
          </li>
          <li>
            <strong>Menos manipulação</strong> que altcoins pequenas e memecoins, que têm pavios falsos, funding instável e “caça a stops”.
          </li>
          <li>O sistema foi construído e calibrado para perpétuos USDⓈ-M.</li>
        </ul>
        <p>
          <strong>Tempos gráficos:</strong> 15m e 1h (padrão). Candles maiores têm menos ruído e menos custo proporcional por operação.
        </p>
        <p>
          <strong>Spot</strong> é mais seguro (sem alavancagem e sem liquidação), mas só permite comprar e não é suportado por esta versão.
        </p>
        <Note kind="warn">Nenhum ativo garante resultado. A maioria das pessoas que opera com robôs no varejo perde dinheiro.</Note>
      </>
    ),
  },
  {
    id: "tempo",
    group: "Conceitos",
    title: "Quanto tempo até confiar nos sinais",
    keywords: "tempo aprender quanto dias semanas meses assertividade 90 porcento esperar",
    body: (
      <>
        <p>
          <strong>Para formar a memória: nenhuma espera.</strong> Ao ligar, o robô já baixa 180 dias de velas reais e calcula o histórico de cada padrão.
        </p>
        <p>
          <strong>Para confiar no resultado: semanas.</strong>
        </p>
        <ul>
          <li>Cada indicador divide a amostra. Muitas combinações não chegam a 30 repetições e ficam de fora — de propósito.</li>
          <li>
            Use 6 a 12 meses de histórico (<C>PATTERN_HISTORY_DAYS=365</C>) para pegar mercado de alta, de baixa e lateral.
          </li>
          <li>
            Deixe <strong>4 a 8 semanas em papel/testnet</strong> e, idealmente, junte 100+ sinais antes de avaliar a taxa de acerto.
          </li>
          <li>O mercado muda: o robô refaz o backtest a cada 24h, mas isso reduz o risco, não elimina.</li>
        </ul>
        <Table
          head={["Fase", "Duração", "O que conferir"]}
          rows={[
            ["Papel", "1–2 semanas", "Dados chegando, sinais aparecendo."],
            ["Testnet", "4–8 semanas", "Stop e alvo colocados; acerto real × histórico."],
            ["Real (sub-conta)", "Só se a testnet confirmar", "Risco ≤ 0,5% por operação."],
          ]}
        />
        <Note>
          Sobre “90% de acerto”: com alvo curto é possível acertar muito, mas cada erro custa 1R e apaga vários acertos — e as taxas sobem o empate.
          Por isso o sistema exige resultado médio positivo e aprovação estável, não só acerto alto. A auditoria simulou 40 mercados sem vantagem
          real: o filtro novo aprovou 0 (o antigo aprovava ~30%). O lado bom: quando aprovar, é mais provável que seja real. O lado ruim: pode passar
          semanas sem operar — isso é esperado. Se na testnet o acerto ficar bem abaixo do histórico, aumente o acerto mínimo e a amostra mínima.
        </Note>
      </>
    ),
  },

  // ───────────────────────────── Instalação ─────────────────────────────
  {
    id: "requisitos",
    group: "Instalação",
    title: "1. Requisitos e extração do zip",
    keywords: "instalar node git extrair zip pasta powershell windows",
    body: (
      <>
        <ul>
          <li>Contas: GitHub, Cloudflare, Railway (entre com o GitHub) e Binance.</li>
          <li>
            Programas: <strong>Node.js 20+ (LTS)</strong> em nodejs.org e <strong>Git for Windows</strong> em git-scm.com.
          </li>
        </ul>
        <p>Feche e abra o PowerShell e confira:</p>
        <Cmd>{`node -v
npm -v
git --version`}</Cmd>
        <p>
          Extraia o zip com o botão direito → <Btn>Extrair tudo…</Btn> em <C>C:\Projetos\temp-extracao</C>. Entre nas subpastas até ver{" "}
          <C>connector</C>, <C>worker</C>, <C>frontend</C> e <C>docs</C>. Esse caminho é a <strong>RAIZ</strong>.
        </p>
        <Note kind="warn">No PowerShell, rode um comando por linha. Não use &amp;&amp;.</Note>
      </>
    ),
  },
  {
    id: "github",
    group: "Instalação",
    title: "2. Subir para o GitHub",
    keywords: "git clone push commit repositorio tradebinance gitignore",
    body: (
      <>
        <Cmd>{`cd C:\\Projetos
git clone https://github.com/corretoresdabahiacom-create/TradeBinance.git
cd C:\\Projetos\\TradeBinance
Get-ChildItem -Force | Where-Object { $_.Name -ne ".git" } | Remove-Item -Recurse -Force`}</Cmd>
        <p>Copie o projeto novo (troque RAIZ pelo seu caminho):</p>
        <Cmd>{`Copy-Item -Path "RAIZ\\*" -Destination "C:\\Projetos\\TradeBinance" -Recurse -Force
Copy-Item -Path "RAIZ\\.gitignore" -Destination "C:\\Projetos\\TradeBinance" -Force
Get-Content .gitignore`}</Cmd>
        <p>
          O <C>.gitignore</C> precisa ter <C>.env</C>, <C>.dev.vars</C> e <C>node_modules/</C>. Depois:
        </p>
        <Cmd>{`git add -A
git status
git commit -m "Plataforma completa: sinais, bot, memória de padrões"
git push origin main`}</Cmd>
        <Note kind="danger">
          O <C>git status</C> nunca pode listar <C>.env</C> ou <C>.dev.vars</C>. Se listar, pare. Se a branch der erro: <C>git branch -M main</C> e{" "}
          <C>git push -u origin main</C>.
        </Note>
      </>
    ),
  },
  {
    id: "dependencias",
    group: "Instalação",
    title: "3. Instalar dependências",
    keywords: "npm install pacotes",
    body: (
      <Cmd>{`cd C:\\Projetos\\TradeBinance\\connector
npm install
cd ..\\worker
npm install
cd ..\\frontend
npm install`}</Cmd>
    ),
  },
  {
    id: "banco",
    group: "Instalação",
    title: "4. Banco de dados (Cloudflare D1)",
    keywords: "d1 database wrangler login create execute schema tabelas database_id remote",
    body: (
      <>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\worker
npx wrangler login
npx wrangler d1 create trade-binance-db`}</Cmd>
        <p>
          Copie o <C>database_id</C> exibido. Abra <C>worker\wrangler.toml</C> no Bloco de Notas e troque <C>COLE-AQUI-O-DATABASE-ID</C> pelo id (o
          bloco já está pronto):
        </p>
        <Cmd>{`[[d1_databases]]
binding = "DB"
database_name = "trade-binance-db"
database_id = "o-id-que-apareceu"`}</Cmd>
        <p>
          Crie as tabelas <strong>no banco real</strong> (o <C>--remote</C> é obrigatório):
        </p>
        <Cmd>{`npx wrangler d1 execute trade-binance-db --remote --file=./schema.sql
npx wrangler d1 execute trade-binance-db --remote --command "SELECT name FROM sqlite_master WHERE type='table'"`}</Cmd>
        <p>Devem aparecer: minute_bars, response_cache, signals, bot_events, pattern_occurrences e bot_settings.</p>
        <Note>
          O banco grava ~1 linha por minuto (barras de 1 minuto) e apaga sozinho dados antigos (barras com mais de 8 dias, eventos com mais de 45).
          Cabe com folga no plano grátis da Cloudflare. Sem o banco, o Worker publicado responde “Banco D1 não configurado” — de propósito.
        </Note>
      </>
    ),
  },
  {
    id: "senhas",
    group: "Instalação",
    title: "5. Senhas (INGEST_TOKEN, ADMIN_TOKEN e READ_TOKEN)",
    keywords: "segredo secret token senha admin ingest leitura read dev.vars gerar",
    body: (
      <>
        <Defs
          items={[
            [<C key="i">INGEST_TOKEN</C>, "Senha que o connector usa para enviar dados ao Worker. Vai no Worker e no Railway (mesmo valor)."],
            [<C key="a">ADMIN_TOKEN</C>, "Senha que você digita no painel “Editar robô”. Só no Worker. Precisa ser diferente da outra."],
            [
              <C key="r">READ_TOKEN</C>,
              "Opcional, recomendada em testnet/real: sem ela, qualquer pessoa com o link do Worker vê suas posições e resultados. Com ela, o painel pede a senha uma vez (fica guardada só no seu navegador).",
            ],
          ]}
        />
        <p>Gere uma senha aleatória (rode duas vezes, uma para cada):</p>
        <Cmd>{`-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})`}</Cmd>
        <p>Grave no Worker (ele pede para colar o valor):</p>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\worker
npx wrangler secret put INGEST_TOKEN
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put READ_TOKEN`}</Cmd>
        <p>
          Para testar no seu computador, crie também <C>worker\.dev.vars</C> com as duas linhas <C>INGEST_TOKEN=…</C> e <C>ADMIN_TOKEN=…</C>.
        </p>
        <Note kind="warn">Guarde as senhas fora da pasta do projeto. Nunca envie em chat, print ou GitHub.</Note>
      </>
    ),
  },
  {
    id: "teste-local",
    group: "Instalação",
    title: "6. Teste local (opcional)",
    keywords: "local wrangler dev npm start localhost 5173 8787 env",
    body: (
      <>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\connector
Copy-Item .env.example .env
notepad .env`}</Cmd>
        <p>
          No <C>.env</C>: <C>WORKER_URL=http://localhost:8787</C>, <C>INGEST_TOKEN=</C> (o mesmo), <C>BOT_ENABLED=true</C>, <C>TRADING_MODE=paper</C>.
          Depois, em 3 janelas separadas do PowerShell:
        </p>
        <p>Na primeira vez, crie as tabelas no banco LOCAL de teste:</p>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\worker
npx wrangler d1 execute trade-binance-db --local --file=./schema.sql`}</Cmd>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\worker
npx wrangler dev`}</Cmd>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\connector
npm start`}</Cmd>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\frontend
npm run dev`}</Cmd>
        <p>
          Abra o endereço mostrado (normalmente http://localhost:5173). Se o connector mostrar erro <strong>451</strong>, a Binance bloqueia sua rede —
          pule para o Railway (Europa).
        </p>
      </>
    ),
  },
  {
    id: "deploy",
    group: "Instalação",
    title: "7. Deploy do Worker e do Painel",
    keywords: "deploy publicar cloudflare pages vite_worker_url workers.dev build dist",
    body: (
      <>
        <h4>Worker</h4>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\worker
npx wrangler deploy`}</Cmd>
        <p>
          Anote a URL (<C>https://trade-binance-worker.SEUUSUARIO.workers.dev</C>). Teste abrindo <C>URL/api/health</C> — deve aparecer{" "}
          <C>"ok": true</C> e <C>"database": "d1"</C>.
        </p>
        <h4>Painel (Cloudflare Pages pelo GitHub)</h4>
        <ol>
          <li>Cloudflare → Workers &amp; Pages → Create → Pages → Connect to Git → TradeBinance.</li>
          <li>
            Root directory: <C>frontend</C> · Build command: <C>npm run build</C> · Output: <C>dist</C>.
          </li>
          <li>
            Variável: <C>VITE_WORKER_URL</C> = URL do Worker (sem barra no final).
          </li>
          <li>Save and Deploy.</li>
        </ol>
        <p>Alternativa pelo PowerShell:</p>
        <Cmd>{`cd C:\\Projetos\\TradeBinance\\frontend
$env:VITE_WORKER_URL="https://SUA-URL-DO-WORKER"
npm run build
npx wrangler pages deploy dist --project-name painel-sinais-ba`}</Cmd>
      </>
    ),
  },
  {
    id: "railway",
    group: "Instalação",
    title: "8. Connector no Railway (Europa)",
    keywords: "railway connector servidor amsterdam eu west variaveis start command",
    body: (
      <>
        <ol>
          <li>railway.com → New Project → Deploy from GitHub repo → TradeBinance.</li>
          <li>
            Settings: Root Directory <C>connector</C> · Start Command <C>npm start</C> · Region <strong>EU West (Amsterdam)</strong>.
          </li>
          <li>Variables (comece assim):</li>
        </ol>
        <Cmd>{`WORKER_URL=https://SUA-URL-DO-WORKER
INGEST_TOKEN=o-mesmo-INGEST_TOKEN
SYMBOL=BTCUSDT
BOT_ENABLED=true
TRADING_MODE=paper
BOT_SYMBOLS=BTCUSDT
BOT_INTERVALS=15m,1h
STOP_WAKE_MINUTES=1
RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`}</Cmd>
        <Note kind="warn">
          <C>RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30</C> é importante: por padrão o Railway mata o processo antigo na hora (0 s) ao atualizar. Com 30 s,
          o robô termina o ciclo em andamento — nunca para entre a ordem de entrada e o stop.
        </Note>
        <p>
          Em Deployments → Logs, procure <strong>“Primeiro trade real recebido nesta conexão”</strong>. Os dados chegam ao painel em até ~1 minuto.
        </p>
        <Note>O plano gratuito do Railway não é garantido para sempre; se o crédito acabar, o connector para e o painel mostra “Sem dados”.</Note>
      </>
    ),
  },
  {
    id: "binance",
    group: "Instalação",
    title: "9. Integrar a Binance com segurança",
    keywords: "api key chave secret binance testnet permissao saque withdrawals ip sub-conta one-way",
    body: (
      <>
        <h4>Testnet (dinheiro de teste)</h4>
        <ol>
          <li>
            Na Binance, abra o <strong>Demo Trading</strong> de Futuros e gere API Key e Secret lá (são diferentes das chaves reais). O robô usa o
            endereço oficial atual do ambiente de teste (<C>demo-fapi.binance.com</C>). Se você já tem chaves do site antigo testnet.binancefuture.com,
            adicione <C>BINANCE_TESTNET_URL=https://testnet.binancefuture.com</C>.
          </li>
          <li>
            No Railway: <C>TRADING_MODE=testnet</C>, <C>BINANCE_API_KEY=…</C>, <C>BINANCE_API_SECRET=…</C>.
          </li>
          <li>
            Para operar os sinais da memória: <C>PATTERN_TRADING_ALLOWED=true</C> e, no painel, ligar “O robô também opera”.
          </li>
        </ol>
        <h4>Real</h4>
        <ul>
          <li>Use uma <strong>sub-conta só para o robô</strong>, com pouco dinheiro.</li>
          <li>
            Chave com <strong>apenas</strong> “Enable Reading” e “Enable Futures”.
          </li>
          <li>
            <strong>NUNCA</strong> marque “Enable Withdrawals” (saque).
          </li>
          <li>Restrinja a chave ao IP do servidor (IP de saída do Railway).</li>
          <li>Conta em One-way Mode.</li>
        </ul>
        <Cmd>{`TRADING_MODE=live
BINANCE_API_KEY=chave-real
BINANCE_API_SECRET=segredo-real
LIVE_TRADING_CONFIRM=EU_ENTENDO_QUE_E_DINHEIRO_REAL`}</Cmd>
        <Note kind="danger">As chaves ficam só nas variáveis do Railway. Nunca no GitHub, no painel, em chat ou print.</Note>
      </>
    ),
  },
  {
    id: "variaveis",
    group: "Instalação",
    title: "Todas as variáveis do connector",
    keywords: "env variaveis configuracao railway lista",
    body: (
      <Table
        head={["Variável", "Para que serve"]}
        rows={[
          [<C key="1">SYMBOL</C>, "Ativo da coleta ao vivo (BTCUSDT)."],
          [<C key="2">WORKER_URL</C>, "Endereço do Worker."],
          [<C key="3">INGEST_TOKEN</C>, "Senha compartilhada com o Worker."],
          [<C key="4">BOT_ENABLED</C>, "true liga o robô (sinais/ordens); false só coleta dados."],
          [<C key="5">TRADING_MODE</C>, "Ignorado: o modo é escolhido no aplicativo (padrão Paper)."],
          [<C key="5b">STOP_POLL_WINDOW_SECONDS</C>, "Depois de PARAR TUDO, por quanto tempo o robô ainda consulta o painel (padrão 60)."],
          [<C key="5c">STOP_WAKE_MINUTES</C>, "0 = depois da janela nunca mais pergunta; N = espia o painel a cada N minutos (padrão 0)."],
          [<C key="6">LIVE_TRADING_CONFIRM</C>, "Frase obrigatória para o modo real."],
          [<C key="7">BINANCE_API_KEY / SECRET</C>, "Chaves da conta real (modo Real; na testnet servem se não houver as chaves próprias)."],
          [<C key="7b">BINANCE_TESTNET_API_KEY / SECRET</C>, "Chaves da testnet (modo Testnet). Opcionais: sem elas vale BINANCE_API_KEY/SECRET."],
          [<C key="7c">ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY</C>, "Gemini e ChatGPT analisam todo sinal: o robô só entra se todas que responderem aprovarem. A Claude só desempata quando há dúvida, até o limite em dólar do quadro do robô. Ficam só no Railway. Claude e ChatGPT cobram por uso; o Gemini tem chave gratuita com limite."],
          [<C key="7d">AI_MAX_PER_DAY</C>, "Teto de análises das IAs por dia (padrão 40)."],
          [<C key="8">BOT_SYMBOLS</C>, "Moedas usadas enquanto você não escolher outras no quadro do robô."],
          [<C key="9">BOT_INTERVALS</C>, "Tempos gráficos (ex.: 15m,1h)."],
          [<C key="10">BOT_STRATEGIES</C>, "Vazio = todas as 5 estratégias."],
          [<C key="11">REQUIRE_ELIGIBILITY</C>, "true = só opera estratégias aprovadas no backtest (false só é aceito em papel)."],
          [<C key="12">BACKTEST_DAYS</C>, "Dias de histórico do backtest das estratégias (padrão 90)."],
          [<C key="13">PAPER_START_BALANCE</C>, "Saldo inicial simulado do modo papel (padrão 1000)."],
          [<C key="14">PATTERN_HISTORY_DAYS</C>, "Dias de velas para a memória (30–365; padrão 180)."],
          [<C key="15">PATTERN_TRADING_ALLOWED</C>, "true permite operar sinais da memória em testnet/real."],
          [<C key="16">MAX_POSITION_NOTIONAL_USDT</C>, "Teto extra do tamanho da posição (0 = sem teto extra)."],
          [<C key="17">BINANCE_WS_BASE</C>, "Opcional; endereço do stream da Binance (deixe vazio)."],
          [<C key="18">BINANCE_TESTNET_URL</C>, "Opcional; endereço do ambiente de teste (padrão demo-fapi.binance.com)."],
          [<C key="n1">NOTIFY_*</C>, "Ajustes dos avisos (tempos gráficos, sinais não validados, minutos de ausência)."],
          [<C key="n2">TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID</C>, "Avisos no Telegram."],
          [<C key="n3">WHATSAPP_*</C>, "Avisos no WhatsApp (callmebot ou cloud)."],
          [<C key="n4">VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT</C>, "Notificação no celular e no computador."],
          [<C key="19">ORPHAN_STOP_PCT</C>, "Distância (%) do stop de emergência em posição sem stop de origem desconhecida (0,5–10; padrão 2)."],
          [<C key="20">BAR_PRICE_BIN</C>, "Opcional; largura das faixas de preço das barras (padrão automático: 1 USDT no BTC)."],
          ["Travas de risco", "Veja “Travas de risco e freio de emergência”."],
        ]}
      />
    ),
  },

  // ───────────────────────────── Problemas e avisos ─────────────────────────────
  {
    id: "problemas",
    group: "Problemas e avisos",
    title: "Se algo der errado",
    keywords: "erro 451 401 503 1021 4120 sem dados nao funciona falha troubleshooting",
    body: (
      <Table
        head={["Sintoma", "Causa provável", "O que fazer"]}
        rows={[
          ["Erro 451", "IP dos EUA/Brasil bloqueado pela Binance", "Rodar o connector no Railway, região Europa."],
          ["“Banco D1 não configurado” (503)", "database_id não preenchido ou deploy antigo", "Seguir “Banco de dados” e rodar npx wrangler deploy de novo."],
          ["“Limite diário grátis do banco atingido”", "Mais de 100 mil gravações no dia no plano grátis da Cloudflare", "Esperar as 21:00 (Brasília) ou assinar o Workers Paid. Antes de usar dinheiro real, assine: sem gravar, o botão PARAR TUDO pode não chegar ao robô."],
          ["410 no log do connector", "Connector antigo enviando para a rota antiga", "Atualizar o connector (git push) — ele envia barras de 1 minuto."],
          ["Painel pede senha de leitura", "READ_TOKEN definido no Worker", "Digitar a senha no campo que aparece no topo."],
          ["Tudo “Sem dados”", "Connector desligado ou WORKER_URL errada", "Ver logs do Railway e a variável WORKER_URL."],
          ["0 trades recebidos", "Rede bloqueada ou conexão silenciosa", "Ver log do connector; ele reconecta sozinho."],
          ["401 no envio de dados", "INGEST_TOKEN diferente", "Usar o mesmo valor no Worker e no Railway."],
          ["503 ao salvar no painel", "ADMIN_TOKEN ausente ou igual ao INGEST_TOKEN", "npx wrangler secret put ADMIN_TOKEN com outro valor."],
          ["“Não autorizado” ao salvar", "Senha digitada errada", "Digite o ADMIN_TOKEN exato, sem espaços."],
          ["Painel sem dados após deploy", "VITE_WORKER_URL errada", "Corrigir no Pages e refazer o deploy."],
          ["Erro -1021", "Relógio fora de sincronia", "O robô ressincroniza sozinho; se persistir, reinicie."],
          ["Erro -2015", "Chave sem permissão ou IP não liberado", "Conferir permissões Futures/Reading e o IP na Binance."],
          ["Erro -4120", "Ordem condicional no endpoint antigo", "O código já usa o novo; se aparecer, envie o log."],
          ["Nenhum sinal por dias", "Filtro rigoroso / amostra pequena", "Normal. Veja a Calibração; reduza indicadores ou amostra mínima com cuidado."],
          ["Sinal “não validado”", "Walk-forward do par ainda não aprovado de forma estável", "É só informativo; o robô não opera esse sinal."],
          ["Alerta “Símbolo sob vigilância”", "Estado incerto após falha de rede ou posição sem dono", "O robô resolve sozinho; confira na Binance se persistir mais de 2 min."],
          ["d1 execute sem efeito", "Faltou --remote", "Rodar de novo com --remote."],
          ["“Muitas requisições” no painel", "Várias abas/aparelhos na mesma rede", "O painel espera e tenta de novo sozinho; feche abas sobrando."],
        ]}
      />
    ),
  },
  {
    id: "avisos",
    group: "Problemas e avisos",
    title: "Avisos importantes",
    keywords: "risco garantia aviso honesto perda dinheiro",
    body: (
      <>
        <ul>
          <li>Os testes automáticos passam, mas nada foi executado contra a Binance real durante o desenvolvimento.</li>
          <li>O acerto mínimo de 70% é um filtro sobre o passado, não uma promessa. O histórico pode não se repetir.</li>
          <li>Aprovação no backtest e no walk-forward reduz a chance de sorte, mas não garante resultado futuro.</li>
          <li>É normal o robô passar dias sem operar: ele só entra quando a evidência é suficiente.</li>
          <li>Comece pequeno, com sub-conta, e use apenas dinheiro que você aceita perder.</li>
          <li>Este aplicativo não é recomendação de investimento.</li>
        </ul>
      </>
    ),
  },
];
