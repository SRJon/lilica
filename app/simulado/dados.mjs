// Dados fictícios do servidor simulado. Tudo sai de `agora` e do cenário, sem estado entre pedidos.

export const CENARIOS = ['vazio', 'conflito', 'parado', 'desfeito', 'muitos-parados', 'erro', 'fora'];
export const FUSO = 'America/Sao_Paulo';

const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;
const FORMATO_LOCAL = new Intl.DateTimeFormat('sv-SE', {
  timeZone: FUSO,
  dateStyle: 'short',
  timeStyle: 'medium',
});

const fixo = (digito) =>
  [8, 4, 4, 4, 12]
    .map((tamanho, i) => (i === 2 ? '4' : i === 3 ? '8' : digito) + digito.repeat(tamanho - 1))
    .join('-');

export const PACIENTE = fixo('9');

const PESSOAS = {
  marina: { id: '10000000-0000-4000-8000-000000000001', nome: 'Marina Valdoreste' },
  celia: { id: '10000000-0000-4000-8000-000000000002', nome: 'Célia Brumalva' },
  longa: {
    id: '10000000-0000-4000-8000-000000000003',
    nome: 'Maria Aparecida Conceição Quintalegre de Albuquerrama Sobralinda',
  },
  joana: { id: '10000000-0000-4000-8000-000000000004', nome: 'Joana Pedraluz' },
};

const REMEDIO = {
  insulina: fixo('1'),
  losartana: fixo('2'),
  paracetamol: fixo('3'),
  donepezila: fixo('4'),
  calcio: fixo('5'),
  metoprolol: fixo('6'),
  colirio: fixo('7'),
  dimenidrinato: fixo('8'),
  dimenidrinatoRepetido: fixo('a'),
};

const PRESCRICAO = Object.fromEntries(
  [
    'insulinaFixa',
    'insulinaVariavel',
    'losartana',
    'paracetamol',
    'donepezila',
    'calcio',
    'metoprolol',
    'dimenidrinato',
  ].map((nome, i) => [nome, `20000000-0000-4000-8000-00000000000${i + 1}`]),
);

// --- tempo ------------------------------------------------------------------

const rfc3339 = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const local = (ms) => FORMATO_LOCAL.format(new Date(ms));

export const diaLocal = (ms) => local(ms).slice(0, 10);

const somarDias = (dia, quantos) =>
  new Date(Date.parse(`${dia}T00:00:00Z`) + quantos * DIA).toISOString().slice(0, 10);

/** Instante em milissegundos de um dia e horário do paciente. */
function noFuso(dia, horario) {
  const comoUtc = Date.parse(`${dia}T${horario}:00Z`);
  const deslocamento = Date.parse(`${local(comoUtc).replace(' ', 'T')}Z`) - comoUtc;
  return comoUtc - deslocamento;
}

/**
 * Relógio do dia. Os horários acompanham `agora` e nunca saem do dia do paciente, para a tela Hoje
 * ter dose atrasada e próxima dose. Só 00:00:00 e o minuto 23:59 fogem da regra.
 */
function criarRelogio(agora) {
  const hoje = diaLocal(agora);
  const inicio = noFuso(hoje, '00:00');
  const hora = Number(local(agora).slice(11, 13));
  const cheia = (h) => `${String(h).padStart(2, '0')}:00`;
  // Antes das 10h, os minutos encolhem na proporção do que já passou do dia.
  const escala = Math.min(1, (agora - inicio) / (600 * MINUTO));
  return {
    agora,
    hoje,
    ontem: somarDias(hoje, -1),
    horasAtras: (h) => cheia(Math.max(0, hora - h)),
    horasAdiante: (h) => (hora + h > 23 ? '23:59' : cheia(hora + h)),
    minutosAtras: (minutos) => agora - minutos * escala * MINUTO,
  };
}

// --- remédios e prescrições ---------------------------------------------------

function criarRemedios(cenario) {
  const base = {
    unidade: 'comprimido',
    via: 'oral',
    rendimento: '30',
    validade_aberto_dias: null,
    exige_receita: false,
    prazo_aviso_dias: 10,
    saldo_minimo_doses: null,
    dias_restantes: null,
    doses_restantes: null,
    baixo: false,
  };
  const lista = [
    {
      id: REMEDIO.donepezila,
      nome: 'Donepezila 10 mg',
      exige_receita: true,
      prazo_aviso_dias: 20,
      saldo: '0',
      dias_restantes: 0,
      baixo: true,
    },
    {
      id: REMEDIO.losartana,
      nome: 'Losartana 50 mg',
      exige_receita: true,
      prazo_aviso_dias: 20,
      saldo: '8',
      dias_restantes: 4,
      baixo: true,
    },
    {
      id: REMEDIO.insulina,
      nome: 'Insulina NPH',
      unidade: 'ui',
      via: 'injetavel',
      rendimento: '1000',
      validade_aberto_dias: 28,
      exige_receita: true,
      prazo_aviso_dias: 20,
      saldo: '240',
      dias_restantes: 12,
      baixo: true,
    },
    {
      id: REMEDIO.calcio,
      nome: 'Associação de carbonato de cálcio 600 mg com colecalciferol 400 UI em comprimidos revestidos',
      rendimento: '60',
      saldo: '45',
      dias_restantes: 45,
    },
    {
      id: REMEDIO.metoprolol,
      nome: 'Metoprolol 25 mg',
      saldo: '60.5',
      dias_restantes: 60,
    },
    {
      id: REMEDIO.colirio,
      nome: 'Colírio lubrificante',
      unidade: 'ml',
      via: 'ocular',
      rendimento: '10',
      validade_aberto_dias: 60,
      saldo: '7.5',
    },
    {
      id: REMEDIO.dimenidrinato,
      nome: 'Dimenidrinato 100 mg',
      saldo_minimo_doses: 4,
      saldo: '10',
      doses_restantes: 10,
    },
    {
      id: REMEDIO.paracetamol,
      nome: 'Paracetamol 200 mg/ml',
      unidade: 'gota',
      rendimento: '300',
      saldo_minimo_doses: 6,
      saldo: '100',
      doses_restantes: 5,
      baixo: true,
    },
  ];
  if (cenario === 'muitos-parados') {
    const nomes = ['Sinvastatina 20 mg', 'Omeprazol 20 mg', 'Furosemida 40 mg', 'Amoxicilina 500 mg'];
    nomes.forEach((nome, i) => lista.push({ id: fixo('bcde'[i]), nome, saldo: '6' }));
  }
  // O mesmo nome de um remédio parado, para a volta pedir confirmação.
  if (cenario === 'parado') {
    lista.push({ id: REMEDIO.dimenidrinatoRepetido, nome: 'Dimenidrinato 100 mg', saldo: '20' });
  }
  return lista.map((remedio) => ({ ...base, ...remedio }));
}

function criarPrescricoes(relogio) {
  const base = {
    tipo: 'fixa',
    quantidade: '1',
    horarios: [],
    horarios_primeiro_dia: null,
    dias_semana: [0, 1, 2, 3, 4, 5, 6],
    inicio: somarDias(relogio.hoje, -40),
    fim: null,
    encerrada_em: null,
    substituida_por: null,
    intervalo_minimo_min: null,
    maximo_dia: null,
    orientacao: '',
    referencia_dia: null,
    tem_anterior: false,
    autor: PESSOAS.marina,
  };
  const lista = [
    {
      id: PRESCRICAO.insulinaFixa,
      remedio_id: REMEDIO.insulina,
      quantidade: '12',
      horarios: [relogio.horasAtras(5)],
      orientacao: 'Aplicar antes da refeição. Trocar o local a cada dose.',
      tem_anterior: true,
    },
    {
      id: PRESCRICAO.insulinaVariavel,
      remedio_id: REMEDIO.insulina,
      tipo: 'variavel',
      quantidade: null,
      horarios: [relogio.horasAdiante(1)],
      orientacao: 'Quantidade conforme a tabela do médico e a glicemia medida na hora.',
      referencia_dia: '8',
    },
    {
      id: PRESCRICAO.losartana,
      remedio_id: REMEDIO.losartana,
      horarios: [relogio.horasAtras(2), relogio.horasAdiante(2)],
    },
    {
      id: PRESCRICAO.paracetamol,
      remedio_id: REMEDIO.paracetamol,
      tipo: 'se_necessario',
      quantidade: '20',
      intervalo_minimo_min: 360,
      maximo_dia: 4,
      orientacao: 'Dar só com dor ou febre. Diluir em meio copo de água.',
    },
    {
      id: PRESCRICAO.donepezila,
      remedio_id: REMEDIO.donepezila,
      horarios: [relogio.horasAtras(6)],
    },
    {
      id: PRESCRICAO.calcio,
      remedio_id: REMEDIO.calcio,
      horarios: [relogio.horasAtras(3)],
      orientacao: 'Tomar junto com a comida.',
    },
    {
      id: PRESCRICAO.metoprolol,
      remedio_id: REMEDIO.metoprolol,
      quantidade: '0.5',
      horarios: [relogio.horasAtras(4), relogio.horasAdiante(3)],
    },
    {
      id: PRESCRICAO.dimenidrinato,
      remedio_id: REMEDIO.dimenidrinato,
      tipo: 'se_necessario',
      intervalo_minimo_min: 480,
      maximo_dia: 3,
      orientacao: 'Dar só com enjoo.',
    },
  ];
  return lista.map((prescricao) => ({ ...base, serie_id: prescricao.id, ...prescricao }));
}

// --- paradas --------------------------------------------------------------------

const PARADA_DESFEITA = '90000000-0000-4000-8000-000000000009';

/** Encerra as prescrições do remédio, como o servidor faz. */
export function criarParada(estado, remedioId, { id, autor, motivo, em }) {
  const parado_em = rfc3339(em);
  return {
    id,
    autor,
    parado_em,
    motivo,
    desfazer_ate: rfc3339(em + DIA),
    prescricoes: estado.prescricoes
      .filter((p) => p.remedio_id === remedioId)
      .map((p) => ({ ...p, encerrada_em: parado_em })),
  };
}

/** Da mais nova para a mais antiga: duas dentro do prazo de desfazer, e uma vencida. */
function criarParadas(estado) {
  const { minutosAtras, agora } = estado.relogio;
  if (estado.cenario === 'muitos-parados') {
    return montarParadas(
      estado,
      estado.remedios.map(({ id }, i) => [
        id,
        i % 2 ? PESSOAS.longa : PESSOAS.celia,
        'O tratamento acabou',
        i < 2 ? minutosAtras(60 * (i + 1)) : agora - i * 3 * DIA,
      ]),
    );
  }
  if (estado.cenario !== 'parado') return {};
  const paradas = [
    [REMEDIO.metoprolol, PESSOAS.celia, 'O médico mandou parar', minutosAtras(120)],
    [REMEDIO.dimenidrinato, PESSOAS.longa, 'Foi cadastrado errado', minutosAtras(300)],
    [REMEDIO.calcio, PESSOAS.marina, 'O tratamento acabou', agora - 5 * DIA],
  ];
  return montarParadas(estado, paradas);
}

function montarParadas(estado, paradas) {
  return Object.fromEntries(
    paradas.map(([remedio, autor, motivo, em], i) => [
      remedio,
      criarParada(estado, remedio, { id: `90000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, autor, motivo, em }),
    ]),
  );
}

/** Remédio parado não gera consumo, prazo nem compra. */
const semConsumo = (remedio) => ({ ...remedio, dias_restantes: null, doses_restantes: null, baixo: false });

export const emUso = (estado) => estado.remedios.filter(({ id }) => !estado.paradas[id]);

/** Parada que já terminou: a da losartana, desfeita no cenário `desfeito`. */
export const jaTerminou = (estado, remedio, parada) =>
  estado.cenario === 'desfeito' && remedio === REMEDIO.losartana && parada === PARADA_DESFEITA;

export function criarParados(estado) {
  return Object.entries(estado.paradas).map(([id, { prescricoes: _encerradas, ...parada }]) => ({
    id,
    nome: estado.remedios.find((remedio) => remedio.id === id).nome,
    parada,
  }));
}

// --- registros ----------------------------------------------------------------

/** Fábrica de registros de um dia. O id é estável dentro do dia. */
function fabricaDeRegistros(dia, agora) {
  let ordem = 0;
  return (campos) => {
    ordem += 1;
    const { em, gravado = em + MINUTO, ...resto } = campos;
    const numero = String(ordem).padStart(4, '0');
    return {
      id: `30000000-0000-4000-8000-${dia.replaceAll('-', '')}${numero}`,
      tipo: 'dose',
      autor: PESSOAS.celia,
      ocorrido_em: rfc3339(em),
      gravado_em: rfc3339(Math.min(gravado, agora)),
      dia,
      dados: null,
      dose: null,
      texto: '',
      importante: false,
      divergente: false,
      fora_do_limite: false,
      conflito: null,
      anulacao: null,
      ...resto,
    };
  };
}

function doseRegistrada(prescricao, remedio, campos = {}) {
  const resultado = campos.resultado ?? 'dada';
  return {
    prescricao_id: prescricao.id,
    remedio_id: remedio.id,
    remedio_nome: remedio.nome,
    unidade: remedio.unidade,
    prevista_para: null,
    quantidade: resultado === 'dada' ? prescricao.quantidade ?? '8' : null,
    motivo: '',
    local_aplicacao:
      resultado === 'dada' && remedio.via === 'injetavel' ? 'Abdome, lado direito' : null,
    ...campos,
    resultado,
  };
}

/** Cuidados de hoje, sem as doses com horário. */
function outrosDeHoje(novo, relogio, estado) {
  const { minutosAtras: ha } = relogio;
  const paracetamol = estado.prescricoes.find((p) => p.id === PRESCRICAO.paracetamol);
  const remedio = estado.remedios.find((r) => r.id === REMEDIO.paracetamol);
  return [
    novo({ em: ha(560), tipo: 'sono', dados: { opcao: 'acordou' }, texto: 'Acordou duas vezes.' }),
    novo({
      em: ha(520),
      tipo: 'refeicao',
      dados: { refeicao: 'cafe', comeu: 'tudo' },
      divergente: true,
    }),
    novo({
      em: ha(515),
      tipo: 'refeicao',
      autor: PESSOAS.marina,
      dados: { refeicao: 'cafe', comeu: 'pouco' },
      texto: 'Deixou o pão quase inteiro.',
      divergente: true,
    }),
    novo({ em: ha(500), tipo: 'liquido', dados: { ml: 200 } }),
    novo({ em: ha(480), tipo: 'higiene', dados: { opcao: 'banho' } }),
    novo({
      em: ha(450),
      gravado: ha(90),
      tipo: 'sinal_vital',
      dados: { medida: 'pressao', sistolica: 130, diastolica: 80 },
    }),
    novo({ em: ha(445), tipo: 'sinal_vital', dados: { medida: 'glicemia', valor: '142' } }),
    novo({ em: ha(440), tipo: 'sinal_vital', dados: { medida: 'temperatura', valor: '36.7' } }),
    novo({ em: ha(400), tipo: 'evacuacao', dados: { opcao: 'normal' } }),
    novo({
      em: ha(330),
      tipo: 'liquido',
      dados: { ml: 2000 },
      anulacao: {
        autor: PESSOAS.celia,
        anulado_em: rfc3339(ha(325)),
        motivo: 'Digitei um zero a mais. O certo era 200 ml.',
      },
    }),
    novo({ em: ha(324), tipo: 'liquido', dados: { ml: 200 } }),
    novo({ em: ha(240), tipo: 'refeicao', dados: { refeicao: 'almoco', comeu: 'metade' } }),
    novo({ em: ha(200), tipo: 'ocorrencia', dados: { ocorrencia: 'dor' }, texto: 'Dor no joelho.' }),
    novo({
      em: ha(180),
      dose: doseRegistrada(paracetamol, remedio),
      texto: 'Reclamou de dor no joelho.',
      fora_do_limite: true,
    }),
    novo({
      em: ha(120),
      tipo: 'ocorrencia',
      autor: PESSOAS.longa,
      dados: { ocorrencia: 'queda' },
      texto:
        'Escorregou ao levantar da poltrona e sentou no chão. Não bateu a cabeça, não ficou com marca e andou sozinha depois.',
      importante: true,
    }),
    novo({
      em: ha(45),
      tipo: 'diario',
      dados: { como_passou: 'normal' },
      texto:
        'Passou a tarde tranquila, ouviu música, conversou bastante e pediu para sentar perto da janela. Ficou cansada depois da caminhada curta no corredor e preferiu descansar.',
    }),
    novo({ em: ha(20), tipo: 'liquido', dados: { ml: 150 } }),
  ];
}

/** Um dia que já passou tem mais de uma página de registros. */
function outrosDeDiaPassado(novo, dia) {
  const liquidos = Array.from({ length: 56 }, (_, i) =>
    novo({ em: noFuso(dia, '07:00') + i * 15 * MINUTO, tipo: 'liquido', dados: { ml: 50 } }),
  );
  return [
    novo({
      em: noFuso(dia, '08:10'),
      tipo: 'refeicao',
      dados: { refeicao: 'cafe', comeu: 'tudo' },
    }),
    novo({
      em: noFuso(dia, '12:20'),
      tipo: 'refeicao',
      dados: { refeicao: 'almoco', comeu: 'pouco' },
    }),
    novo({ em: noFuso(dia, '20:00'), tipo: 'diario', dados: { como_passou: 'bem' } }),
    ...liquidos,
  ];
}

// --- doses com horário ----------------------------------------------------------

/**
 * O que aconteceu hoje em cada dose, pela prescrição e pela posição do horário.
 * Nos extremos do dia falta horário de um dos lados: às 00:00:00 nada passou, e depois de 23:59:00
 * nada falta. A dose sem registro segue o relógio, então um dos blocos de Hoje fica vazio ali.
 */
function relatosDeHoje(prescricao, posicao, cenario) {
  const conflito = cenario === 'conflito';
  const chave = `${prescricao.id}/${posicao}`;
  const roteiro = {
    [`${PRESCRICAO.donepezila}/0`]: ['dada', conflito ? 'dose-repetida' : 'dose-simples'],
    [`${PRESCRICAO.insulinaFixa}/0`]: ['dada', conflito ? 'dose-resolvida' : 'dose-corrigida'],
    [`${PRESCRICAO.metoprolol}/0`]: cenario === 'parado' ? ['atrasada', null] : ['nao_dada', 'dose-nao-dada'],
    [`${PRESCRICAO.metoprolol}/1`]: [conflito ? 'conferir_antes' : 'pendente', null],
    [`${PRESCRICAO.calcio}/0`]: ['recusada', 'dose-recusada'],
    [`${PRESCRICAO.losartana}/0`]: [cenario === 'desfeito' ? 'conferir_antes' : 'atrasada', null],
  };
  return roteiro[chave] ?? ['pendente', null];
}

/** Os registros de cada roteiro, do mais antigo para o mais novo. */
function registrosDoRoteiro(roteiro, novo, dose, em) {
  const segundo = (minutos, conflito, anulacao = null) => {
    const primeiro = novo({ em: em(5), dose: dose() });
    return [
      primeiro,
      novo({
        em: em(minutos),
        autor: PESSOAS.longa,
        dose: dose(),
        conflito: { com: primeiro.id, ...conflito },
        anulacao,
      }),
    ];
  };
  const roteiros = {
    'dose-simples': () => [novo({ em: em(5), dose: dose() })],
    'dose-nao-dada': () => [
      novo({ em: em(10), dose: dose({ resultado: 'nao_dada', motivo: 'Pressão baixa na hora.' }) }),
    ],
    'dose-recusada': () => [
      novo({
        em: em(15),
        autor: PESSOAS.longa,
        dose: dose({
          resultado: 'recusada',
          motivo: 'Cuspiu o comprimido e não quis tentar de novo, mesmo com água e com iogurte.',
        }),
      }),
    ],
    'dose-corrigida': () => [
      novo({
        em: em(4),
        dose: dose({ local_aplicacao: 'Coxa direita' }),
        anulacao: {
          autor: PESSOAS.celia,
          anulado_em: rfc3339(em(8)),
          motivo: 'Anotei o local errado.',
        },
      }),
      novo({ em: em(9), dose: dose() }),
    ],
    'dose-repetida': () =>
      segundo(25, { resolucao: null, resolvido_por: null, resolvido_em: null }),
    'dose-resolvida': () =>
      segundo(
        12,
        { resolucao: 'mesma_dose', resolvido_por: PESSOAS.marina, resolvido_em: rfc3339(em(40)) },
        { autor: PESSOAS.marina, anulado_em: rfc3339(em(40)), motivo: 'mesma dose' },
      ),
  };
  return roteiro === null ? [] : roteiros[roteiro]();
}

function situacaoNoDia(prescricao, posicao, dia, relogio, cenario) {
  if (dia === relogio.hoje) {
    const [situacao, roteiro] = relatosDeHoje(prescricao, posicao, cenario);
    const prevista = noFuso(dia, prescricao.horarios[posicao]);
    const semRegistro = situacao === 'atrasada' || situacao === 'pendente';
    if (!semRegistro) return [situacao, roteiro];
    return [prevista < relogio.agora ? 'atrasada' : 'pendente', roteiro];
  }
  return dia < relogio.hoje ? ['dada', 'dose-simples'] : ['pendente', null];
}

function criarDoses(estado, dia, novo) {
  const { relogio, cenario } = estado;
  const doses = estado.prescricoes.flatMap((prescricao) =>
    prescricao.horarios.map((horario, posicao) => {
      const remedio = estado.remedios.find((r) => r.id === prescricao.remedio_id);
      const prevista = noFuso(dia, horario);
      const em = (minutos) => Math.min(prevista + minutos * MINUTO, relogio.agora);
      const dose = (campos) =>
        doseRegistrada(prescricao, remedio, { prevista_para: rfc3339(prevista), ...campos });
      const [situacao, roteiro] = situacaoNoDia(prescricao, posicao, dia, relogio, cenario);
      return {
        prescricao_id: prescricao.id,
        remedio_id: remedio.id,
        remedio_nome: remedio.nome,
        unidade: remedio.unidade,
        via: remedio.via,
        tipo: prescricao.tipo,
        quantidade: prescricao.quantidade,
        orientacao: prescricao.orientacao,
        prevista_para: rfc3339(prevista),
        situacao,
        conferir_por: situacao !== 'conferir_antes' ? null : cenario === 'desfeito' ? 'parada' : 'mudanca',
        ultimo_local: estado.ultimoLocal(remedio),
        registros: registrosDoRoteiro(roteiro, novo, dose, em),
      };
    }),
  );
  return doses.sort((a, b) => a.prevista_para.localeCompare(b.prevista_para));
}

// --- estado -------------------------------------------------------------------

const maisNovoPrimeiro = (a, b) =>
  b.ocorrido_em.localeCompare(a.ocorrido_em) || b.id.localeCompare(a.id);

function criarReposicoes(estado) {
  const { minutosAtras } = estado.relogio;
  const andamento = {
    [REMEDIO.losartana]: { situacao: 'receita_solicitada', responsavel: PESSOAS.longa },
    [REMEDIO.insulina]: { situacao: 'aberta', responsavel: PESSOAS.celia },
  };
  return emUso(estado)
    .filter((remedio) => remedio.baixo)
    .map((remedio, i) => ({
      id: `40000000-0000-4000-8000-00000000000${i + 1}`,
      remedio_id: remedio.id,
      remedio_nome: remedio.nome,
      exige_receita: remedio.exige_receita,
      dias_restantes: remedio.dias_restantes,
      doses_restantes: remedio.doses_restantes,
      situacao: 'aberta',
      situacao_desde: rfc3339(minutosAtras(60) - i * DIA),
      responsavel: null,
      ...andamento[remedio.id],
    }));
}

function criarEquipe(estado) {
  const membro = (pessoa, papel, situacao = 'ativo') => ({
    usuario_id: pessoa.id,
    nome: pessoa.nome,
    papel,
    situacao,
  });
  const sozinha = [membro(PESSOAS.marina, 'responsavel')];
  if (estado.vazio) return { membros: sozinha, convites: [] };
  return {
    membros: [
      ...sozinha,
      membro(PESSOAS.celia, 'cuidadora'),
      membro(PESSOAS.longa, 'cuidadora'),
      membro(PESSOAS.joana, 'cuidadora', 'removido'),
    ],
    convites: [
      {
        id: '50000000-0000-4000-8000-000000000001',
        tipo: 'entrada',
        papel: 'cuidadora',
        usuario_destino: null,
        expira_em: rfc3339(estado.relogio.agora + 2 * DIA),
      },
      {
        id: '50000000-0000-4000-8000-000000000002',
        tipo: 'redefinicao',
        papel: null,
        usuario_destino: PESSOAS.celia,
        expira_em: rfc3339(estado.relogio.agora + DIA),
      },
    ],
  };
}

/** Monta tudo que o simulado responde, para um instante e um cenário. */
export function criarEstado(agora, cenario = null) {
  const relogio = criarRelogio(agora);
  const vazio = cenario === 'vazio';
  const estado = {
    relogio,
    cenario,
    vazio,
    usuario: { ...PESSOAS.marina, telefone: '+5500000000001' },
    paciente: {
      id: PACIENTE,
      nome: 'Dona Aurélia Montebranco',
      nascimento: vazio ? null : '1940-05-10',
      alergias: vazio ? '' : 'Penicilina, frutos do mar e corante amarelo de comprimido.',
      fuso: FUSO,
      hora_resumo: '20:00',
    },
    remedios: vazio ? [] : criarRemedios(cenario),
    prescricoes: vazio ? [] : criarPrescricoes(relogio),
    plantao: vazio
      ? null
      : {
          id: '60000000-0000-4000-8000-000000000001',
          cuidadora: PESSOAS.celia,
          inicio: rfc3339(relogio.minutosAtras(580)),
          fim: null,
        },
    ultimoLocal: (remedio) =>
      remedio.via === 'injetavel'
        ? {
            local_aplicacao: 'Abdome, lado direito',
            ocorrido_em: rfc3339(
              Math.min(noFuso(relogio.hoje, relogio.horasAtras(5)) + 9 * MINUTO, agora),
            ),
          }
        : null,
  };
  estado.paradas = criarParadas(estado);
  estado.equipe = criarEquipe(estado);
  estado.reposicoes = criarReposicoes(estado);
  return estado;
}

/** A dose de remédio parado só fica na lista com registro. A de depois da parada nem existe. */
function foiCobrada(estado, dose) {
  const parada = estado.paradas[dose.remedio_id];
  return !parada || (dose.prevista_para < parada.parado_em && dose.registros.length > 0);
}

/** O que a ficha oferece para registrar: a dose vencida antes da parada, e a de parada desfeita. */
function criarSemRegistro(estado, remedio) {
  const { hoje, ontem, agora } = estado.relogio;
  const parada = estado.paradas[remedio.id];
  return [ontem, hoje]
    .flatMap((dia) => criarDoses(estado, dia, fabricaDeRegistros(dia, agora)))
    .filter((dose) => dose.remedio_id === remedio.id && dose.registros.length === 0)
    .filter((dose) => (parada ? dose.prevista_para < parada.parado_em : dose.conferir_por === 'parada'));
}

/** Doses e registros de um dia. Um sai do outro, então a contagem do resumo sempre fecha. */
export function criarDia(estado, dia) {
  const { relogio } = estado;
  if (estado.vazio) return { doses: [], registros: [] };
  const novo = fabricaDeRegistros(dia, relogio.agora);
  const doses = criarDoses(estado, dia, novo).filter((dose) => foiCobrada(estado, dose));
  let outros = [];
  if (dia === relogio.hoje) outros = outrosDeHoje(novo, relogio, estado);
  if (dia < relogio.hoje) outros = outrosDeDiaPassado(novo, dia);
  const registros = [...doses.flatMap((dose) => dose.registros), ...outros];
  return { doses, registros: registros.sort(maisNovoPrimeiro) };
}

export function criarSeNecessario(estado) {
  const { registros } = criarDia(estado, estado.relogio.hoje);
  return estado.prescricoes
    .filter((prescricao) => prescricao.tipo === 'se_necessario' && !estado.paradas[prescricao.remedio_id])
    .map((prescricao) => {
      const remedio = estado.remedios.find((r) => r.id === prescricao.remedio_id);
      const ultima = registros.find((r) => r.dose?.prescricao_id === prescricao.id);
      return {
        prescricao_id: prescricao.id,
        remedio_id: remedio.id,
        remedio_nome: remedio.nome,
        unidade: remedio.unidade,
        via: remedio.via,
        quantidade: prescricao.quantidade,
        orientacao: prescricao.orientacao,
        intervalo_minimo_min: prescricao.intervalo_minimo_min,
        maximo_dia: prescricao.maximo_dia,
        ultimo_local: null,
        ultima_dose: ultima
          ? { registro_id: ultima.id, autor: ultima.autor, ocorrido_em: ultima.ocorrido_em }
          : null,
      };
    });
}

export function criarResumo(estado, dia) {
  const { doses, registros } = criarDia(estado, dia);
  const validos = registros.filter((registro) => !registro.anulacao);
  const doTipo = (tipo) => validos.filter((registro) => registro.tipo === tipo);
  const contar = (situacao) => doses.filter((dose) => dose.situacao === situacao).length;
  const refeicoes = ['cafe', 'lanche_manha', 'almoco', 'lanche_tarde', 'jantar', 'ceia'];
  return {
    dia,
    importantes: doTipo('ocorrencia').filter((registro) => registro.importante),
    refeicoes: refeicoes
      .map((refeicao) => doTipo('refeicao').filter((r) => r.dados.refeicao === refeicao))
      .filter((relatos) => relatos.length > 0)
      .map((relatos) => ({
        refeicao: relatos[0].dados.refeicao,
        divergente: relatos.some((r) => r.divergente),
        registros: relatos,
      })),
    diarios: doTipo('diario'),
    doses: {
      previstas: doses.length,
      dadas: contar('dada'),
      recusadas: contar('recusada'),
      nao_dadas: contar('nao_dada'),
      atrasadas: contar('atrasada'),
      em_conflito: validos.filter((r) => r.conflito && r.conflito.resolucao === null).length,
    },
    liquido_ml: doTipo('liquido').reduce((soma, r) => soma + r.dados.ml, 0),
  };
}

export function criarFicha(estado, remedio) {
  const { relogio } = estado;
  const parada = estado.paradas[remedio.id] ?? null;
  const aberta = relogio.minutosAtras(60) - 24 * DIA;
  const aConferir = criarDia(estado, relogio.hoje).registros.filter(
    ({ conflito, dose }) =>
      dose?.remedio_id === remedio.id && dose.resultado === 'dada' && conflito && conflito.resolucao === null,
  );
  return {
    ...(parada ? semConsumo(remedio) : remedio),
    parada,
    sem_registro: criarSemRegistro(estado, remedio),
    doses_a_conferir: aConferir.map(({ id, dose }) => ({
      registro_id: id,
      prescricao_id: dose.prescricao_id,
      prevista_para: dose.prevista_para,
    })),
    saldo_se_a_mais: aConferir.length > 0 ? '-1' : remedio.saldo,
    prescricoes: parada ? [] : estado.prescricoes.filter((p) => p.remedio_id === remedio.id),
    embalagem_aberta:
      remedio.validade_aberto_dias === null
        ? null
        : {
            id: `70000000-${remedio.id.slice(9)}`,
            aberta_em: rfc3339(aberta),
            vence_em: somarDias(diaLocal(aberta), remedio.validade_aberto_dias),
            encerrada_em: null,
            autor: PESSOAS.celia,
          },
    ultimo_local: estado.ultimoLocal(remedio),
  };
}

/** A insulina tem histórico longo. Os outros têm só o cadastro. */
export function criarAlteracoes(estado, remedio) {
  const trocas = remedio.id === REMEDIO.insulina ? 30 : 0;
  const alteracao = (i, campos) => ({
    id: `80000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    autor: i % 3 === 0 ? PESSOAS.longa : PESSOAS.marina,
    criada_em: rfc3339(estado.relogio.agora - (trocas - i + 1) * 3 * DIA),
    ...campos,
  });
  const cadastro = alteracao(0, {
    motivo: 'cadastro',
    item_tipo: 'remedio',
    item_id: remedio.id,
    valor_antigo: null,
    valor_novo: { nome: remedio.nome, unidade: remedio.unidade, rendimento: remedio.rendimento },
  });
  const lista = Array.from({ length: trocas }, (_, i) =>
    alteracao(i + 1, {
      motivo: i % 2 ? 'Mudança na consulta.' : 'O médico trocou a dose por telefone e mandou a receita.',
      item_tipo: 'prescricao',
      item_id: PRESCRICAO.insulinaFixa,
      valor_antigo: { quantidade: String(10 + (i % 3)) },
      valor_novo: { quantidade: String(10 + ((i + 1) % 3)) },
    }),
  );
  return [cadastro, ...lista].reverse();
}

/** A losartana tem movimento de sobra para a segunda página. Os outros têm um de cada motivo. */
export function criarMovimentos(estado, remedio) {
  const motivos = ['dose', 'dose', 'contagem', 'devolucao', 'entrada'];
  return Array.from({ length: remedio.id === REMEDIO.losartana ? 60 : motivos.length }, (_, i) => {
    const motivo = motivos[i % motivos.length];
    return {
      id: `81000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      motivo,
      quantidade: { dose: '-1', contagem: '8', devolucao: '0.5', entrada: '30' }[motivo],
      saldo: motivo === 'contagem' ? '8' : remedio.saldo,
      dose_a_mais: i === 0,
      ocorrido_em: rfc3339(estado.relogio.minutosAtras(60) - i * 9 * 60 * 60_000),
      autor: i % 3 === 0 ? PESSOAS.longa : PESSOAS.celia,
    };
  });
}

const CATALOGO = [
  ['Losartana 50 mg', 'Losartana potássica', 'comprimido'],
  ['Losartana 100 mg', 'Losartana potássica', 'comprimido'],
  ['Losartana 50 mg com hidroclorotiazida 12,5 mg', 'Losartana e hidroclorotiazida', 'comprimido'],
  ['Insulina NPH 100 UI/ml', 'Insulina humana', 'suspensão injetável'],
  ['Paracetamol 200 mg/ml', 'Paracetamol', 'solução oral'],
  ['Metoprolol 25 mg', 'Succinato de metoprolol', 'comprimido'],
].map(([nome, substancia, forma], i) => ({
  ean: String(i).padStart(13, '0'),
  nome,
  substancia,
  forma,
}));

const semAcento = (texto) =>
  texto
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

export function buscarNoCatalogo(trecho) {
  const procurado = semAcento(trecho.trim());
  if (procurado.length < 3) return [];
  return CATALOGO.filter((item) =>
    semAcento(`${item.nome} ${item.substancia}`).includes(procurado),
  ).slice(0, 20);
}

// --- escrita --------------------------------------------------------------------
// O que volta sai do corpo enviado e dos dados do cenário. Nada fica gravado.

/** Remédio do cadastro, ainda sem saldo e sem prescrição. */
export const remedioNovo = (corpo) => ({
  validade_aberto_dias: null,
  prazo_aviso_dias: corpo.exige_receita ? 20 : 10,
  saldo_minimo_doses: null,
  ...corpo,
  saldo: '0',
  dias_restantes: null,
  doses_restantes: null,
  baixo: false,
});

export function prescricaoNova(estado, corpo, remedioId, anterior = null) {
  const { motivo: _motivo, comecar_agora: agora, parada: _parada, confirma_nome: _confirma, ...campos } = corpo;
  return {
    remedio_id: remedioId,
    serie_id: anterior?.serie_id ?? corpo.id,
    quantidade: null,
    horarios: [],
    horarios_primeiro_dia: null,
    dias_semana: [0, 1, 2, 3, 4, 5, 6],
    inicio: anterior && !agora ? somarDias(estado.relogio.hoje, 1) : estado.relogio.hoje,
    fim: null,
    encerrada_em: null,
    substituida_por: null,
    intervalo_minimo_min: null,
    maximo_dia: null,
    orientacao: '',
    referencia_dia: null,
    tem_anterior: anterior !== null,
    autor: PESSOAS.marina,
    ...campos,
  };
}

/** Registro enviado agora por quem está com a sessão aberta. */
export function registroNovo(estado, corpo) {
  const { relogio } = estado;
  const novo = fabricaDeRegistros(relogio.hoje, relogio.agora);
  const base = novo({ em: relogio.agora, autor: PESSOAS.marina });
  return {
    ...base,
    id: corpo.id,
    tipo: corpo.tipo,
    ocorrido_em: corpo.ocorrido_em,
    dia: diaLocal(Date.parse(corpo.ocorrido_em)),
    dados: corpo.dados,
    texto: corpo.texto ?? '',
    importante: corpo.importante ?? false,
  };
}

export function doseNova(estado, corpo) {
  const prescricao = estado.prescricoes.find((p) => p.id === corpo.prescricao_id);
  if (!prescricao) return null;
  const remedio = estado.remedios.find((r) => r.id === prescricao.remedio_id);
  const dada = corpo.resultado === 'dada';
  return {
    ...registroNovo(estado, { ...corpo, tipo: 'dose', dados: null }),
    dose: doseRegistrada(prescricao, remedio, {
      resultado: corpo.resultado,
      prevista_para: corpo.prevista_para ?? null,
      quantidade: dada ? corpo.quantidade ?? prescricao.quantidade : null,
      motivo: corpo.motivo ?? '',
      local_aplicacao: corpo.local_aplicacao ?? null,
    }),
    fora_do_limite: corpo.confirmacoes.includes('fora_do_limite'),
  };
}

export const instante = rfc3339;
export const diasDepois = somarDias;
