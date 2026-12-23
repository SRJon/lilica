// Fonte: docs/design/direcao.md. Os nomes e valores saem de lá.

const corClara = {
  fundo: '#F1F5FB',
  superficie: '#FFFFFF',
  elevada: '#FFFFFF',
  linha: '#D3DCEA',
  contorno: '#6B7890',
  texto: '#16203A',
  'texto-2': '#4A5670',
  caneta: '#1E46B4',
  'sobre-caneta': '#FFFFFF',
  'caneta-fraca': '#DFE8FC',
  marca: '#FFE45C',
  'sobre-marca': '#16203A',
  vermelha: '#A81C28',
  'vermelha-fraca': '#FCE4E6',
  // Escurece a tela atrás da folha.
  veu: 'rgba(15, 22, 40, 0.45)',
};

const corEscura: Record<keyof typeof corClara, string> = {
  fundo: '#0F1628',
  superficie: '#182138',
  elevada: '#222D49',
  linha: '#324062',
  contorno: '#8391B0',
  texto: '#EAF0FB',
  'texto-2': '#AEBAD2',
  caneta: '#9DB8FF',
  'sobre-caneta': '#0F1628',
  'caneta-fraca': '#24355F',
  marca: '#463D08',
  'sobre-marca': '#FFE873',
  vermelha: '#FFA6AA',
  'vermelha-fraca': '#4A1D25',
  // Escurece a tela atrás da folha.
  veu: 'rgba(0, 0, 0, 0.6)',
};

export const tokens = {
  cor: {
    claro: corClara,
    escuro: corEscura,
  },
  texto: {
    dado: { tamanho: 32, peso: '700' },
    tela: { tamanho: 26, peso: '700' },
    titulo: { tamanho: 22, peso: '700' },
    base: { tamanho: 18, peso: '400' },
    menor: { tamanho: 16, peso: '400' },
    navegacao: { tamanho: 15, peso: '400' },
    altura: { texto: 1.45, titulo: 1.2 },
  },
  espaco: {
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    6: 24,
    8: 32,
    12: 48,
  },
  raio: {
    controle: 10,
    item: 6,
    capsula: 999,
  },
  medida: {
    alvoToque: 48,
    alvoCampo: 52,
    larguraMinima: 360,
    quebraComputador: 960,
    margemCelular: 16,
    margemComputador: 48,
    navegacaoLateral: 248,
    conteudoMaximo: 1080,
    formulario: 560,
  },
} as const;

export type NomeCor = keyof typeof corClara;
export type Cores = Record<NomeCor, string>;
