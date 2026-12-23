import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { diaDaSemana, diaPorExtenso, diasNoMes, mesPorExtenso, somarDias } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { ErroDeCampo } from './ErroDeCampo';
import { DentroDaFolha, Folha } from './Folha';
import { Icone } from './Icone';
import { usarFoco } from './foco';
import { Texto } from './Texto';

export interface DataProps {
  rotulo: string;
  // Dia no formato AAAA-MM-DD, ou nada quando a pessoa ainda não escolheu.
  dia: string | null;
  aoAlterar: (dia: string) => void;
  // Último dia escolhível. Dia depois dele fica desabilitado.
  maximo?: string;
  // Hoje no fuso do paciente, passado pela tela. Marca o dia e abre o mês certo.
  hoje?: string;
  // Tira o ano do gatilho quando é o ano de `hoje`. Para onde o espaço é curto.
  anoSoSeOutro?: boolean;
  erro?: string;
}

const SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
// Setas: esquerda e direita andam um dia; cima e baixo, uma semana.
const PASSO_DA_TECLA: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

const mesDe = (dia: string) => dia.slice(0, 7);
const primeiroDoMes = (mes: string) => `${mes}-01`;

interface EventoDeTecla {
  key: string;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface BotaoMesProps {
  direcao: 'anterior' | 'proximo';
  desabilitado: boolean;
  aoPressionar: () => void;
}

function BotaoMes({ direcao, desabilitado, aoPressionar }: BotaoMesProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const anterior = direcao === 'anterior';
  return (
    <Pressable
      role="button"
      aria-label={anterior ? 'Mês anterior' : 'Próximo mês'}
      aria-disabled={desabilitado}
      disabled={desabilitado}
      onPress={aoPressionar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.botaoMes, { opacity: desabilitado ? 0.5 : 1 }, foco.contorno]}
    >
      <Icone nome={anterior ? 'anterior' : 'proximo'} cor="caneta" />
    </Pressable>
  );
}

interface DiaCelulaProps {
  dia: string;
  selecionado: boolean;
  marcaHoje: boolean;
  desabilitado: boolean;
  // Só um dia entra no Tab: o que tem o cursor.
  cursor: boolean;
  registrar: (elemento: View | null) => void;
  aoEscolher: () => void;
  aoTeclar: (evento: EventoDeTecla) => void;
}

function DiaCelula({ dia, selecionado, marcaHoje, desabilitado, cursor, registrar, aoEscolher, aoTeclar }: DiaCelulaProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const numero = Number(dia.slice(8));
  // O React Native não conhece aria-pressed nem aria-current: no Android, o escolhido vai em
  // aria-selected, e o dia de hoje vai no nome.
  const web = Platform.OS === 'web';
  const extras = (
    web
      ? { onKeyDown: aoTeclar, tabIndex: cursor ? 0 : -1, 'aria-pressed': selecionado, 'aria-current': marcaHoje ? 'date' : undefined }
      : { 'aria-selected': selecionado }
  ) as object;
  return (
    <Pressable
      ref={registrar}
      role="button"
      aria-label={!web && marcaHoje ? `${diaPorExtenso(dia)}, hoje` : diaPorExtenso(dia)}
      aria-disabled={desabilitado}
      disabled={desabilitado}
      {...extras}
      onPress={aoEscolher}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[
        estilo.celula,
        {
          backgroundColor: selecionado ? cores.caneta : 'transparent',
          borderColor: marcaHoje ? cores.caneta : 'transparent',
          opacity: desabilitado ? 0.5 : 1,
        },
        foco.contorno,
      ]}
    >
      <Texto papel="base" cor={selecionado ? 'sobre-caneta' : 'texto'} forte={selecionado || marcaHoje}>
        {numero}
      </Texto>
    </Pressable>
  );
}

function diaInicial(dia: string | null, hoje?: string, maximo?: string): string {
  const inicial = dia ?? hoje ?? maximo;
  if (!inicial) throw new Error('Data sem dia, hoje ou máximo: a tela precisa passar um deles.');
  // Cursor em dia desabilitado deixaria o mês sem nenhum dia no Tab.
  return maximo !== undefined && inicial > maximo ? maximo : inicial;
}

// O gatilho mostra o dia por extenso e abre o mês numa folha.
// Dentro de outra folha, o mês abre no fluxo, e Esc fecha só ele.
export function Data({ rotulo, dia, aoAlterar, maximo, hoje, anoSoSeOutro = false, erro }: DataProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const idRotulo = useId();
  const idErro = useId();
  const noFluxo = useContext(DentroDaFolha);
  const base = diaInicial(dia, hoje, maximo);

  const [aberto, setAberto] = useState(false);
  const [mes, setMes] = useState(() => mesDe(base));
  const [ativo, setAtivo] = useState(base);
  const celulas = useRef(new Map<string, View | null>());
  const gatilhoRef = useRef<View>(null);
  // Só o movimento por tecla pede foco. Abrir a folha pede foco por aoAbrir.
  const pendenteFoco = useRef(false);

  function focarDia(alvo: string) {
    const elemento = celulas.current.get(alvo) as unknown as { focus?: () => void } | null | undefined;
    elemento?.focus?.();
  }

  useEffect(() => {
    if (!aberto || !pendenteFoco.current) return;
    pendenteFoco.current = false;
    focarDia(ativo);
  }, [aberto, ativo]);

  // No fluxo não há Modal para dar o foco: o dia ativo recebe o foco na web.
  useEffect(() => {
    if (aberto && noFluxo && Platform.OS === 'web') focarDia(ativo);
  }, [aberto, noFluxo]);

  const proximoMes = somarDias(primeiroDoMes(mes), diasNoMes(mes));
  const proximoDesabilitado = maximo !== undefined && proximoMes > maximo;
  const temErro = Boolean(erro);
  const semAno = anoSoSeOutro && dia?.slice(0, 4) === hoje?.slice(0, 4);
  const porExtenso = dia ? diaPorExtenso(dia) : 'Escolha uma data';
  const mostrado = semAno ? porExtenso.replace(/ de \d{4}$/, '') : porExtenso;

  function abrir() {
    setMes(mesDe(base));
    setAtivo(base);
    setAberto(true);
  }

  function focarAoAbrir() {
    focarDia(ativo);
  }

  function fechar() {
    setAberto(false);
    if (noFluxo && Platform.OS === 'web') gatilhoRef.current?.focus();
  }

  function escolher(escolhido: string) {
    if (maximo !== undefined && escolhido > maximo) return;
    aoAlterar(escolhido);
    fechar();
  }

  function irPara(alvo: string) {
    if (maximo !== undefined && alvo > maximo) return;
    pendenteFoco.current = true;
    setAtivo(alvo);
    setMes(mesDe(alvo));
  }

  function mudarMes(sentido: -1 | 1) {
    const novoMes = mesDe(somarDias(primeiroDoMes(mes), sentido < 0 ? -1 : diasNoMes(mes)));
    const ultimo = diasNoMes(novoMes);
    const diaDoMes = Math.min(Number(ativo.slice(8)), ultimo);
    let novoAtivo = `${novoMes}-${String(diaDoMes).padStart(2, '0')}`;
    if (maximo !== undefined && novoAtivo > maximo) novoAtivo = maximo;
    setMes(novoMes);
    setAtivo(novoAtivo);
  }

  function aoTeclarNoDia(evento: EventoDeTecla) {
    const passo = PASSO_DA_TECLA[evento.key];
    if (passo === undefined) return;
    evento.preventDefault?.();
    irPara(somarDias(ativo, passo));
  }

  // Esc é do Modal. No fluxo, Esc fecha só o mês, e o evento não chega à folha de fora.
  function aoSoltarTecla(evento: EventoDeTecla) {
    if (evento.key !== 'Escape' || !aberto || !noFluxo) return;
    evento.stopPropagation?.();
    fechar();
  }

  const primeiro = diaDaSemana(primeiroDoMes(mes));
  const dias = Array.from({ length: diasNoMes(mes) }, (_, i) => `${mes}-${String(i + 1).padStart(2, '0')}`);

  const calendario = (
    <>
      <View style={estilo.cabecalho}>
        <BotaoMes direcao="anterior" desabilitado={false} aoPressionar={() => mudarMes(-1)} />
        <View style={estilo.mes}>
          <Texto papel="base" forte>
            {mesPorExtenso(mes)}
          </Texto>
        </View>
        <BotaoMes direcao="proximo" desabilitado={proximoDesabilitado} aoPressionar={() => mudarMes(1)} />
      </View>
      <View style={estilo.grade} aria-hidden>
        {SEMANA.map((letra, i) => (
          <View key={`s${i}`} style={estilo.celula}>
            <Texto papel="menor" cor="texto-2">
              {letra}
            </Texto>
          </View>
        ))}
      </View>
      <View style={estilo.grade}>
        {Array.from({ length: primeiro }, (_, i) => (
          <View key={`v${i}`} style={estilo.celula} />
        ))}
        {dias.map((d) => (
          <DiaCelula
            key={d}
            dia={d}
            selecionado={d === dia}
            marcaHoje={d === hoje}
            desabilitado={maximo !== undefined && d > maximo}
            cursor={d === ativo}
            registrar={(elemento) => {
              celulas.current.set(d, elemento);
            }}
            aoEscolher={() => escolher(d)}
            aoTeclar={aoTeclarNoDia}
          />
        ))}
      </View>
    </>
  );

  return (
    <View style={estilo.campo} {...({ onKeyUp: aoSoltarTecla } as object)}>
      <View nativeID={idRotulo}>
        <Texto papel="menor" forte>
          {rotulo}
        </Texto>
      </View>
      <Pressable
        ref={gatilhoRef}
        role="button"
        aria-label={`${rotulo}: ${mostrado}`}
        aria-haspopup="dialog"
        aria-expanded={aberto}
        aria-invalid={temErro}
        aria-describedby={temErro ? idErro : undefined}
        onPress={aberto && noFluxo ? fechar : abrir}
        onFocus={foco.onFocus}
        onBlur={foco.onBlur}
        style={[
          estilo.gatilho,
          { backgroundColor: cores.superficie, borderColor: temErro ? cores.vermelha : cores.contorno },
          foco.contorno,
        ]}
      >
        <Icone nome="data" cor="caneta" tamanho={20} />
        <View style={estilo.encolhe}>
          <Texto papel="base" cor={dia ? 'texto' : 'texto-2'}>
            {mostrado}
          </Texto>
        </View>
      </Pressable>
      <ErroDeCampo id={idErro} texto={erro} />

      {noFluxo ? (
        aberto ? (
          <View style={[estilo.fluxo, { borderColor: cores.contorno, backgroundColor: cores.superficie }]}>
            {calendario}
          </View>
        ) : null
      ) : (
        <Folha aberta={aberto} titulo={rotulo} aoFechar={fechar} aoAbrir={focarAoAbrir}>
          {calendario}
        </Folha>
      )}
    </View>
  );
}

const estilo = StyleSheet.create({
  campo: {
    gap: tokens.espaco[2],
  },
  encolhe: {
    flexShrink: 1,
  },
  gatilho: {
    minHeight: tokens.medida.alvoCampo,
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[3],
    paddingVertical: tokens.espaco[2],
  },
  fluxo: {
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    padding: tokens.espaco[2],
  },
  cabecalho: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: tokens.espaco[2],
  },
  // No Android o texto não encolhe sozinho: ampliado, ele poria o botão do próximo mês fora da folha.
  mes: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
  },
  botaoMes: {
    minWidth: tokens.medida.alvoToque,
    minHeight: tokens.medida.alvoToque,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: tokens.raio.item,
  },
  grade: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  celula: {
    width: '14.2857%',
    minHeight: tokens.medida.alvoToque,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: tokens.raio.item,
  },
});
