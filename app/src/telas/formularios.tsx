import type { JSX } from 'react';
import { StyleSheet, View } from 'react-native';
import type { components } from '../api/tipos';
import type { NomeIcone } from '../componentes/Icone';
import { Numero } from '../componentes/Numero';
import { Radio } from '../componentes/Radio';
import { Seletor } from '../componentes/Seletor';
import { Texto } from '../componentes/Texto';
import { compararQuantidade, lerQuantidade } from '../formato/quantidade';
import { tokens } from '../tema/tokens';

type Schemas = components['schemas'];

export type Envio = Schemas['EnvioDeRegistro'];
export type TipoDeCuidado = Envio['tipo'];
export type Valores = Readonly<Record<string, string | null>>;
export type Erros = Readonly<Record<string, string>>;
export interface CamposProps {
  valores: Valores;
  erros: Erros;
  aoAlterar: (campo: string, valor: string) => void;
  // A referência de cada campo, para a tela levar o foco ao que tem erro.
  alvo: (campo: string) => (elemento: { focus(): void } | null) => void;
}
export interface Formulario {
  rotulo: string;
  icone: NomeIcone;
  vazio: Valores;
  Campos: (props: CamposProps) => JSX.Element;
  montar: (valores: Valores) => { dados: Envio['dados'] } | { erros: Erros };
}

type Dados = Envio['dados'];
type Refeicao = Schemas['Refeicao'];
type Medida = Schemas['DadosDeMedida']['medida'];
type MedidaDoSinal = Schemas['DadosDePressao']['medida'] | Medida;

interface Opcao<T extends string> {
  valor: T;
  rotulo: string;
}

// Opções são as do contrato: o tipo de cada lista vem do schema, e não de texto digitado à mão.
const REFEICOES: Opcao<Refeicao>[] = [
  { valor: 'cafe', rotulo: 'Café' },
  { valor: 'lanche_manha', rotulo: 'Lanche da manhã' },
  { valor: 'almoco', rotulo: 'Almoço' },
  { valor: 'lanche_tarde', rotulo: 'Lanche da tarde' },
  { valor: 'jantar', rotulo: 'Jantar' },
  { valor: 'ceia', rotulo: 'Ceia' },
];

const COMEU: Opcao<Schemas['DadosDeRefeicao']['comeu']>[] = [
  { valor: 'tudo', rotulo: 'Tudo' },
  { valor: 'metade', rotulo: 'Metade' },
  { valor: 'pouco', rotulo: 'Pouco' },
  { valor: 'nada', rotulo: 'Nada' },
];

const MEDIDAS: Opcao<MedidaDoSinal>[] = [
  { valor: 'pressao', rotulo: 'Pressão' },
  { valor: 'glicemia', rotulo: 'Glicemia' },
  { valor: 'temperatura', rotulo: 'Temperatura' },
  { valor: 'saturacao', rotulo: 'Saturação' },
  { valor: 'peso', rotulo: 'Peso' },
];

const UNIDADE_DA_MEDIDA: Record<Medida, { unidade: string; passo: string }> = {
  glicemia: { unidade: 'mg/dL', passo: '1' },
  temperatura: { unidade: '°C', passo: '0.1' },
  saturacao: { unidade: '%', passo: '1' },
  peso: { unidade: 'kg', passo: '0.1' },
};

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[4] },
});

function achar<T extends string>(valor: string | null | undefined, opcoes: readonly Opcao<T>[]): Opcao<T> | null {
  return opcoes.find((opcao) => opcao.valor === valor) ?? null;
}

// Inteiro dentro do intervalo, lido do texto digitado. Fração e texto ilegível voltam null.
function inteiro(bruto: string | null | undefined, minimo: number, maximo: number): number | null {
  const canonico = lerQuantidade(bruto ?? '');
  if (canonico === null || canonico.includes('.')) return null;
  const numero = Number(canonico);
  return numero >= minimo && numero <= maximo ? numero : null;
}

// Valor medido, na forma exata do contrato. Zero e texto ilegível voltam null.
function valorMedido(bruto: string | null | undefined): string | null {
  const canonico = lerQuantidade(bruto ?? '');
  if (canonico === null || compararQuantidade(canonico, '0') <= 0) return null;
  return canonico;
}

function erroSe(erros: Record<string, string>): { erros: Erros } | null {
  return Object.keys(erros).length > 0 ? { erros } : null;
}

// Formulário de uma pergunta só: um rádio, que nasce sem escolha.
interface Escolha<T extends string> {
  rotulo: string;
  icone: NomeIcone;
  campo: string;
  pergunta: string;
  erro: string;
  opcoes: Opcao<T>[];
  dados: (valor: T) => Dados;
}

function formularioDeEscolha<T extends string>(escolha: Escolha<T>): Formulario {
  const { rotulo, icone, campo, pergunta, erro, opcoes, dados } = escolha;
  return {
    rotulo,
    icone,
    vazio: { [campo]: null },
    Campos: ({ valores, erros, aoAlterar, alvo }: CamposProps) => (
      <Radio
        rotulo={pergunta}
        opcoes={opcoes}
        valor={achar(valores[campo], opcoes)?.valor ?? null}
        aoAlterar={(valor) => aoAlterar(campo, valor)}
        erro={erros[campo]}
        ref={alvo(campo)}
      />
    ),
    montar: (valores) => {
      const escolhido = achar(valores[campo], opcoes);
      return escolhido ? { dados: dados(escolhido.valor) } : { erros: { [campo]: erro } };
    },
  };
}

const refeicao: Formulario = {
  rotulo: 'Refeição',
  icone: 'refeicao',
  vazio: { refeicao: null, comeu: null },
  Campos: ({ valores, erros, aoAlterar, alvo }: CamposProps) => (
    <View style={estilo.pilha}>
      <Seletor
        rotulo="Qual refeição"
        opcoes={REFEICOES}
        valor={achar(valores.refeicao, REFEICOES)?.valor ?? null}
        aoAlterar={(valor) => aoAlterar('refeicao', valor)}
        erro={erros.refeicao}
        ref={alvo('refeicao')}
      />
      <Radio
        rotulo="Quanto comeu"
        opcoes={COMEU}
        valor={achar(valores.comeu, COMEU)?.valor ?? null}
        aoAlterar={(valor) => aoAlterar('comeu', valor)}
        erro={erros.comeu}
        ref={alvo('comeu')}
      />
    </View>
  ),
  montar: (valores) => {
    const alvo = achar(valores.refeicao, REFEICOES);
    const comeu = achar(valores.comeu, COMEU);
    const erros: Record<string, string> = {};
    if (!alvo) erros.refeicao = 'Escolha a refeição.';
    if (!comeu) erros.comeu = 'Escolha quanto comeu.';
    const falha = erroSe(erros);
    if (falha || !alvo || !comeu) return falha ?? { erros };
    return { dados: { refeicao: alvo.valor, comeu: comeu.valor } };
  },
};

const liquido: Formulario = {
  rotulo: 'Líquido',
  icone: 'liquido',
  vazio: { ml: '200' },
  Campos: ({ valores, erros, aoAlterar, alvo }: CamposProps) => (
    <Numero
      rotulo="Quantidade em ml"
      valor={valores.ml ?? ''}
      aoAlterar={(valor) => aoAlterar('ml', valor)}
      passo="50"
      erro={erros.ml}
      ref={alvo('ml')}
    />
  ),
  montar: (valores) => {
    const ml = inteiro(valores.ml, 1, 5000);
    if (ml === null) return { erros: { ml: 'Digite a quantidade em ml, de 1 a 5000, sem casas decimais.' } };
    return { dados: { ml } };
  },
};

const sinalVital: Formulario = {
  rotulo: 'Sinal vital',
  icone: 'sinalVital',
  vazio: { medida: null, valor: null, sistolica: null, diastolica: null },
  Campos: ({ valores, erros, aoAlterar, alvo }: CamposProps) => {
    const medida = achar(valores.medida, MEDIDAS)?.valor ?? null;
    return (
      <View style={estilo.pilha}>
        <Seletor
          rotulo="Qual sinal"
          opcoes={MEDIDAS}
          valor={medida}
          aoAlterar={(nova) => {
            if (nova === medida) return;
            aoAlterar('medida', nova);
            aoAlterar('valor', '');
            aoAlterar('sistolica', '');
            aoAlterar('diastolica', '');
          }}
          erro={erros.medida}
          ref={alvo('medida')}
        />
        {medida === 'pressao' ? (
          <>
            <Texto papel="menor" cor="texto-2">
              Escreva por inteiro, como 130 por 80.
            </Texto>
            <Numero
              rotulo="Sistólica em mmHg"
              valor={valores.sistolica ?? ''}
              aoAlterar={(valor) => aoAlterar('sistolica', valor)}
              passo="1"
              minimo="1"
              erro={erros.sistolica}
              ref={alvo('sistolica')}
            />
            <Numero
              rotulo="Diastólica em mmHg"
              valor={valores.diastolica ?? ''}
              aoAlterar={(valor) => aoAlterar('diastolica', valor)}
              passo="1"
              minimo="1"
              erro={erros.diastolica}
              ref={alvo('diastolica')}
            />
          </>
        ) : medida ? (
          <Numero
            key={medida}
            // Unidade no rótulo: o leitor de tela do Android não anuncia o texto à parte.
            rotulo={`Valor medido em ${UNIDADE_DA_MEDIDA[medida].unidade}`}
            valor={valores.valor ?? ''}
            aoAlterar={(valor) => aoAlterar('valor', valor)}
            passo={UNIDADE_DA_MEDIDA[medida].passo}
            erro={erros.valor}
            ref={alvo('valor')}
          />
        ) : null}
      </View>
    );
  },
  montar: (valores) => {
    const medida = achar(valores.medida, MEDIDAS)?.valor ?? null;
    if (medida === null) return { erros: { medida: 'Escolha o sinal.' } };
    if (medida === 'pressao') {
      const sistolica = inteiro(valores.sistolica, 1, 400);
      const diastolica = inteiro(valores.diastolica, 1, 400);
      const erros: Record<string, string> = {};
      if (sistolica === null) erros.sistolica = 'Digite a sistólica, de 1 a 400 mmHg, sem casas decimais.';
      if (diastolica === null) erros.diastolica = 'Digite a diastólica, de 1 a 400 mmHg, sem casas decimais.';
      const falha = erroSe(erros);
      if (falha || sistolica === null || diastolica === null) return falha ?? { erros };
      return { dados: { medida: 'pressao', sistolica, diastolica } };
    }
    const valor = valorMedido(valores.valor);
    if (valor === null) {
      return { erros: { valor: 'Digite o valor medido, maior que zero, com até três casas decimais.' } };
    }
    return { dados: { medida, valor } };
  },
};

const higiene = formularioDeEscolha<Schemas['DadosDeHigiene']['opcao']>({
  rotulo: 'Higiene',
  icone: 'higiene',
  campo: 'opcao',
  pergunta: 'O que foi feito',
  erro: 'Escolha o que foi feito.',
  opcoes: [
    { valor: 'banho', rotulo: 'Banho' },
    { valor: 'banho_no_leito', rotulo: 'Banho no leito' },
    { valor: 'troca_de_fralda', rotulo: 'Troca de fralda' },
    { valor: 'dentes', rotulo: 'Dentes' },
  ],
  dados: (opcao) => ({ opcao }),
});

const evacuacao = formularioDeEscolha<Schemas['DadosDeEvacuacao']['opcao']>({
  rotulo: 'Evacuação',
  icone: 'evacuacao',
  campo: 'opcao',
  pergunta: 'Como foi',
  erro: 'Escolha como foi.',
  opcoes: [
    { valor: 'normal', rotulo: 'Normal' },
    { valor: 'mole', rotulo: 'Mole' },
    { valor: 'dura', rotulo: 'Dura' },
    { valor: 'nao_evacuou', rotulo: 'Não evacuou' },
  ],
  dados: (opcao) => ({ opcao }),
});

const sono = formularioDeEscolha<Schemas['DadosDeSono']['opcao']>({
  rotulo: 'Sono',
  icone: 'sono',
  campo: 'opcao',
  pergunta: 'Como dormiu',
  erro: 'Escolha como dormiu.',
  opcoes: [
    { valor: 'bem', rotulo: 'Bem' },
    { valor: 'acordou', rotulo: 'Acordou' },
    { valor: 'mal', rotulo: 'Mal' },
    { valor: 'cochilo', rotulo: 'Cochilo' },
  ],
  dados: (opcao) => ({ opcao }),
});

const diario = formularioDeEscolha<Schemas['DadosDeDiario']['como_passou']>({
  rotulo: 'Diário',
  icone: 'diario',
  campo: 'como_passou',
  pergunta: 'Como passou',
  erro: 'Escolha como passou.',
  opcoes: [
    { valor: 'bem', rotulo: 'Bem' },
    { valor: 'normal', rotulo: 'Normal' },
    { valor: 'mal', rotulo: 'Mal' },
  ],
  dados: (como_passou) => ({ como_passou }),
});

const ocorrencia = formularioDeEscolha<Schemas['DadosDeOcorrencia']['ocorrencia']>({
  rotulo: 'Ocorrência',
  icone: 'ocorrencia',
  campo: 'ocorrencia',
  pergunta: 'O que houve',
  erro: 'Escolha o que houve.',
  opcoes: [
    { valor: 'queda', rotulo: 'Queda' },
    { valor: 'vomito', rotulo: 'Vômito' },
    { valor: 'dor', rotulo: 'Dor' },
    { valor: 'febre', rotulo: 'Febre' },
    { valor: 'outra', rotulo: 'Outra' },
  ],
  dados: (ocorrencia) => ({ ocorrencia }),
});

export const FORMULARIOS: Readonly<Record<TipoDeCuidado, Formulario>> = {
  refeicao,
  diario,
  liquido,
  sinal_vital: sinalVital,
  higiene,
  evacuacao,
  sono,
  ocorrencia,
};

// Ordem da grade do protótipo, sem dose.
export const ORDEM_DOS_TIPOS: readonly TipoDeCuidado[] = [
  'refeicao',
  'liquido',
  'sinal_vital',
  'higiene',
  'evacuacao',
  'sono',
  'diario',
  'ocorrencia',
];

// Refeição mais provável para a hora. Fronteiras de hora cheia: madrugada e noite vão para ceia.
export function refeicaoDaHora(hora: string): Refeicao {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new RangeError(`hora inválida: ${hora}`);
  const horas = Number(hora.slice(0, 2));
  if (horas < 5 || horas >= 22) return 'ceia';
  if (horas < 10) return 'cafe';
  if (horas < 12) return 'lanche_manha';
  if (horas < 15) return 'almoco';
  if (horas < 18) return 'lanche_tarde';
  return 'jantar';
}
