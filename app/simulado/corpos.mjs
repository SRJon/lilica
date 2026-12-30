// Forma dos corpos de escrita, igual à do contrato. O teste compara as duas, campo a campo.

const casa = (padrao) => (valor) => typeof valor === 'string' && padrao.test(valor);
const texto = (minimo, maximo) => (valor) =>
  typeof valor === 'string' && valor.length >= minimo && valor.length <= maximo;
const comLetra = (maximo) => (valor) => texto(1, maximo)(valor) && /\S/.test(valor);
const um = (...opcoes) => (valor) => opcoes.includes(valor);
const inteiro = (minimo, maximo = Number.MAX_SAFE_INTEGER) => (valor) =>
  Number.isInteger(valor) && valor >= minimo && valor <= maximo;
const ouNulo = (regra) => (valor) => valor === null || regra(valor);
const lista = (regra, minimo = 0) => (valor) =>
  Array.isArray(valor) &&
  valor.length >= minimo &&
  new Set(valor).size === valor.length &&
  valor.every(regra);

const ID = casa(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const INSTANTE = (valor) => casa(/^\d{4}-\d{2}-\d{2}T.+Z$/)(valor) && !Number.isNaN(Date.parse(valor));
const DIA = (valor) => casa(/^\d{4}-\d{2}-\d{2}$/)(valor) && !Number.isNaN(Date.parse(valor));
const HORARIO = casa(/^([01]\d|2[0-3]):[0-5]\d$/);
const TELEFONE = casa(/^\+[1-9]\d{7,14}$/);
const QUANTIDADE = casa(/^\d{1,9}(\.\d{1,3})?$/);
const POSITIVA = casa(/^(?!0+(\.0+)?$)\d{1,9}(\.\d{1,3})?$/);
const LOGICO = (valor) => typeof valor === 'boolean';
const NOME = comLetra(200);
const MOTIVO = comLetra(500);
const TEXTO = texto(0, 2000);
const CODIGO = texto(1, 200);
const SENHA = texto(8, 200);
const APARELHO = texto(0, 100);

export const REFEICOES = ['cafe', 'lanche_manha', 'almoco', 'lanche_tarde', 'jantar', 'ceia'];

/** Nome do primeiro campo ausente, desconhecido ou fora da forma. `null` com o corpo certo. */
function objeto(exigidos, opcionais = {}) {
  const campos = { ...exigidos, ...opcionais };
  return (corpo) => {
    const ausente = Object.keys(exigidos).find((campo) => corpo[campo] === undefined);
    if (ausente) return ausente;
    const errado = Object.entries(corpo).find(
      ([campo, valor]) => !Object.hasOwn(campos, campo) || !campos[campo](valor),
    );
    return errado ? errado[0] : null;
  };
}

/** O valor de `campo` escolhe a forma do corpo inteiro. */
const porOpcao = (campo, formas) => (corpo) =>
  Object.hasOwn(formas, corpo[campo]) ? formas[corpo[campo]](corpo) : campo;

// --- remédio e prescrição ---------------------------------------------------------

const REMEDIO = {
  nome: NOME,
  unidade: um('comprimido', 'gota', 'ml', 'ui'),
  via: um(
    'oral',
    'sublingual',
    'injetavel',
    'topica',
    'ocular',
    'nasal',
    'otologica',
    'inalatoria',
    'retal',
    'outra',
  ),
  rendimento: POSITIVA,
  exige_receita: LOGICO,
};
const VALIDADE = { validade_aberto_dias: ouNulo(inteiro(1)) };
const AVISO = { prazo_aviso_dias: inteiro(1) };
const MINIMO = { saldo_minimo_doses: ouNulo(inteiro(0)) };

const HORARIOS = lista(HORARIO);
const DIAS_DA_SEMANA = lista(inteiro(0, 6), 1);

function prescricao(base, comHorario = {}, comuns = {}) {
  const forma = (exigidos, opcionais) =>
    objeto({ ...base, tipo: texto(1, 20), ...exigidos }, { ...comuns, ...opcionais });
  return porOpcao('tipo', {
    fixa: forma(
      { quantidade: POSITIVA, horarios: HORARIOS, ...comHorario },
      { dias_semana: DIAS_DA_SEMANA, orientacao: TEXTO, fim: DIA },
    ),
    variavel: forma(
      { horarios: HORARIOS, orientacao: TEXTO, referencia_dia: POSITIVA, ...comHorario },
      { dias_semana: DIAS_DA_SEMANA, fim: DIA },
    ),
    se_necessario: forma(
      { quantidade: POSITIVA, intervalo_minimo_min: inteiro(1), maximo_dia: inteiro(1) },
      { orientacao: TEXTO, fim: DIA },
    ),
  });
}

const TROCA = { id: ID, motivo: MOTIVO, comecar_agora: LOGICO };
const trocaDeAmanha = prescricao(TROCA);
const trocaDeHoje = prescricao(TROCA, { horarios_primeiro_dia: HORARIOS });

// --- registros ----------------------------------------------------------------------

const opcao = (...opcoes) => objeto({ opcao: um(...opcoes) });
const medida = objeto({ medida: texto(1, 20), valor: POSITIVA });
const PRESSAO = inteiro(1, 400);

const DADOS = {
  refeicao: objeto({ refeicao: um(...REFEICOES), comeu: um('tudo', 'metade', 'pouco', 'nada') }),
  diario: objeto({ como_passou: um('bem', 'normal', 'mal') }),
  liquido: objeto({ ml: inteiro(1, 5000) }),
  sinal_vital: porOpcao('medida', {
    pressao: objeto({ medida: um('pressao'), sistolica: PRESSAO, diastolica: PRESSAO }),
    glicemia: medida,
    temperatura: medida,
    saturacao: medida,
    peso: medida,
  }),
  higiene: opcao('banho', 'banho_no_leito', 'troca_de_fralda', 'dentes'),
  evacuacao: opcao('normal', 'mole', 'dura', 'nao_evacuou'),
  sono: opcao('bem', 'acordou', 'mal', 'cochilo'),
  ocorrencia: objeto({ ocorrencia: um('queda', 'vomito', 'dor', 'febre', 'outra') }),
};

export const TIPOS_DE_REGISTRO = ['dose', ...Object.keys(DADOS)];

const ehObjeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor);

function registro(corpo) {
  if (!Object.hasOwn(DADOS, corpo.tipo)) return 'tipo';
  const envelope = objeto(
    { id: ID, tipo: texto(1, 20), ocorrido_em: INSTANTE, dados: ehObjeto },
    { texto: TEXTO, ...(corpo.tipo === 'ocorrencia' && { importante: LOGICO }) },
  );
  return envelope(corpo) ?? DADOS[corpo.tipo](corpo.dados);
}

const dose = objeto(
  {
    id: ID,
    prescricao_id: ID,
    ocorrido_em: INSTANTE,
    resultado: um('dada', 'recusada', 'nao_dada'),
    origem: um('na_hora', 'fila'),
    confirmacoes: lista(um('fora_do_limite', 'conferir_antes')),
  },
  {
    prevista_para: INSTANTE,
    motivo: MOTIVO,
    quantidade: POSITIVA,
    local_aplicacao: texto(1, 100),
    texto: TEXTO,
    a_mais_de: lista(ID),
  },
);

// --- estoque --------------------------------------------------------------------------

const CONTAGEM = { id: ID, ocorrido_em: INSTANTE };
const contagemPorUnidade = objeto({ ...CONTAGEM, quantidade: QUANTIDADE });
const contagemPorFracao = objeto({
  ...CONTAGEM,
  fechadas: inteiro(0, 1000),
  fracao: um('cheio', 'tres_quartos', 'metade', 'um_quarto', 'vazio'),
});

// --- corpos ---------------------------------------------------------------------------

const usoDeEntrada = objeto(
  { codigo: CODIGO, nome: NOME, telefone: TELEFONE, senha: SENHA },
  { aceito_termo: LOGICO, aparelho: APARELHO },
);
const usoDeRedefinicao = objeto({ codigo: CODIGO, senha: SENHA });

export const CORPOS = {
  sessao: objeto({ telefone: TELEFONE, senha: CODIGO }, { aparelho: APARELHO }),
  consultaDeConvite: objeto({ codigo: CODIGO }),
  // Só o convite de redefinição dispensa nome e telefone.
  usoDeConvite: (corpo) =>
    corpo.codigo === 'codigo-redefinicao' ? usoDeRedefinicao(corpo) : usoDeEntrada(corpo),
  dispositivo: objeto({ token: texto(1, 4096), plataforma: um('android', 'web') }),
  paciente: objeto({
    nome: NOME,
    nascimento: ouNulo(DIA),
    alergias: TEXTO,
    fuso: texto(1, 100),
    hora_resumo: HORARIO,
  }),
  convite: objeto({ papel: um('responsavel', 'cuidadora') }),
  remedioNovo: objeto({ id: ID, ...REMEDIO }, { ...VALIDADE, ...AVISO, ...MINIMO }),
  remedioAlterado: objeto({ ...REMEDIO, ...VALIDADE, ...AVISO, ...MINIMO }, { motivo: texto(0, 500) }),
  parada: objeto({ id: ID, motivo: MOTIVO }),
  desfazer: objeto({}, { confirma_nome: LOGICO }),
  prescricaoNova: prescricao({ id: ID }, {}, { parada: ID, confirma_nome: LOGICO }),
  prescricaoAlterada: (corpo) =>
    corpo.comecar_agora === true ? trocaDeHoje(corpo) : trocaDeAmanha(corpo),
  volta: objeto({ id: ID, motivo: MOTIVO }),
  dose,
  respostaDeConflito: objeto({ resposta: um('mesma_dose', 'dose_a_mais') }),
  registro,
  anulacao: objeto({ motivo: MOTIVO }),
  entrada: objeto({ id: ID, embalagens: inteiro(1, 1000), ocorrido_em: INSTANTE }),
  contagem: (corpo) =>
    'fechadas' in corpo || 'fracao' in corpo ? contagemPorFracao(corpo) : contagemPorUnidade(corpo),
  abertura: objeto({ id: ID, aberta_em: INSTANTE }),
  apagar: objeto({ senha: CODIGO, nome: texto(1, 200) }),
};
