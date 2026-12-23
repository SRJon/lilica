import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Keyboard, Platform, StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { pedir, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Data } from '../componentes/Data';
import { Ficha } from '../componentes/Ficha';
import { focarTrecho } from '../componentes/foco';
import { Hora } from '../componentes/Hora';
import { Numero } from '../componentes/Numero';
import { Radio } from '../componentes/Radio';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { comUnidade } from '../formato/quantidade';
import { diaEHora } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { usarAgora } from './agora';
import { AvisoDeCampos } from './AvisoDeCampos';
import {
  camposDe,
  comSinal,
  contadaDe,
  contaDaEntrada,
  diferencaEscrita,
  ditoDaAbertura,
  ditoDaEntrada,
  emFrasco,
  errosDaRecusa,
  falhaDoEnvio,
  ler,
  mexeu,
  MODOS,
  naTela,
  NO_RECADO,
  palavrasDe,
  QUANTO_HA,
  saldoAntes,
  TITULOS,
  totalDe,
  vencimentoDe,
  éIdEmUso,
  éRelogio,
  type Campos,
  type ComErro,
  type Contada,
  type ContagemGravada,
  type DadosDaFicha,
  type EmbalagemAberta,
  type EntradaGravada,
  type Erros,
  type Falha,
  type Modo,
  type Pedido,
} from './estoque';
import { saldoEscrito } from './FichaDoRemedio';
import { SairSemSalvar, usarFecharDaAba, usarVoltarDoAndroid } from './FormRemedio';
import { diaEscrito, momentoEscrito, type Contexto } from './Historico';

type Alterar = (parcial: Partial<Campos>) => void;
type Focavel = { focus(): void };

// Constante: usarAgora refaz o relógio quando a lista muda.
const CHAVES = ['remedios'] as const;
const MUDAM_COM_O_ESTOQUE = ['remedios', 'reposicoes', 'doses'];
const CAMINHO: Record<Modo, string> = { entrada: 'entradas', contagem: 'contagens', abertura: 'aberturas' };

const rotaDaFicha = (id: string) => `/remedios/${encodeURIComponent(id)}` as const;

export interface EstoqueProps {
  ficha: DadosDaFicha;
  // Ausente quando o endereço não diz qual, ou diz um que não existe.
  modo?: Modo;
}

export function Estoque({ ficha, modo }: EstoqueProps) {
  const { id: paciente, fuso } = usarPaciente();
  const agora = usarAgora(paciente, CHAVES);
  // Contar de novo é outro preenchimento, com outro id.
  const [vez, setVez] = useState(0);
  const contexto: Contexto = { unidade: ficha.unidade, fuso, hoje: diaEHora(agora, fuso).dia };
  if (!modo) return <EscolherModo ficha={ficha} />;
  return <FormEstoque key={vez} ficha={ficha} modo={modo} contexto={contexto} aoRecomecar={() => setVez((antes) => antes + 1)} />;
}

function EscolherModo({ ficha }: { ficha: DadosDaFicha }) {
  const roteador = useRouter();
  const rota = rotaDaFicha(ficha.id);
  return (
    <Tela titulo="Estoque" apoio={ficha.nome} volta={{ rotulo: 'Ficha do remédio', aoTocar: () => roteador.dismissTo(rota) }}>
      <View style={estilo.pilha}>
        <Saldo ficha={ficha} />
        <View style={estilo.junto}>
          {MODOS.map((modo) => (
            <Botao key={modo} rotulo={TITULOS[modo]} aoTocar={() => roteador.replace(`${rota}/estoque?modo=${modo}`)} />
          ))}
        </View>
      </View>
    </Tela>
  );
}

function Saldo({ ficha }: { ficha: DadosDaFicha }) {
  return (
    <View testID="remedio-estoque-saldo">
      <Texto papel="menor" cor="texto-2">
        No app
      </Texto>
      <Texto papel="base" forte>
        {saldoEscrito(ficha)}
      </Texto>
    </View>
  );
}

interface FormEstoqueProps {
  ficha: DadosDaFicha;
  modo: Modo;
  contexto: Contexto;
  aoRecomecar: () => void;
}

function FormEstoque({ ficha, modo, contexto, aoRecomecar }: FormEstoqueProps) {
  const roteador = useRouter();
  const mostraRecado = usarRecado();
  const [partida] = useState(() => camposDe(ficha.unidade, new Date().toISOString(), contexto.fuso));
  const [campos, setCampos] = useState(partida);
  const [erros, setErros] = useState<Erros>({});
  const foco = usarFocoDoEstoque();
  const envio = usarEnvio({ ficha, modo, campos, contexto, foco, setErros });
  const { enviando, travado, falha, semResposta, contada, salvo } = envio;
  // Para onde ir depois de confirmar a saída.
  const [saida, setSaida] = useState<{ aberta: boolean; seguir: () => void }>({ aberta: false, seguir: () => undefined });
  // Sair com uma tentativa sem resposta perde o id, e preencher de novo contaria duas vezes.
  const segurar = !salvo && (semResposta || mexeu(campos, partida));
  const voltar = () => roteador.dismissTo(rotaDaFicha(ficha.id));

  function sairPara(seguir: () => void) {
    if (!salvo && travado.current) {
      mostraRecado('O envio continua. Veja o resultado na ficha do remédio.', 'andamento');
      seguir();
    } else if (segurar) setSaida({ aberta: true, seguir });
    else seguir();
  }
  usarVoltarDoAndroid(segurar || enviando, () => sairPara(voltar));
  usarFecharDaAba(segurar || enviando);

  // Durante o envio nada muda: o que está na tela é o que foi enviado.
  const alterar: Alterar = (parcial) => {
    if (travado.current) return;
    setCampos((atuais) => ({ ...atuais, ...parcial }));
    const corrigidos = Object.keys(parcial).flatMap((campo) => LIGADOS[campo] ?? [campo]);
    setErros((atuais) => Object.fromEntries(Object.entries(atuais).filter(([campo]) => !corrigidos.includes(campo))));
  };

  const grupo: GrupoProps = { campos, erros, alterar, foco, ficha };
  const aoCadastro = () => sairPara(() => roteador.push(`${rotaDaFicha(ficha.id)}/cadastro`));
  const comErro = Object.values(erros).filter(Boolean).length;
  return (
    <>
      <Tela
        titulo={TITULOS[modo]}
        apoio={ficha.nome}
        volta={{ rotulo: 'Ficha do remédio', aoTocar: () => sairPara(voltar) }}
        formulario
        rolagem={foco.rolagem}
        acao={
          // Depois de contar, a ação sai daqui: o segundo toque de quem tocou duas vezes fecharia o resultado.
          contada ? undefined : (
            <Botao tipo="cheio" rotulo={`Salvar ${modo}`} ocupado={enviando} aoTocar={() => void envio.enviar()} testID="remedio-estoque-acao" />
          )
        }
      >
        <View style={estilo.pilha} aria-busy={enviando}>
          <Saldo ficha={contada ? { ...ficha, saldo: contada.gravada.saldo } : ficha} />
          {contada ? (
            <Resultado contada={contada} contexto={contexto} foco={foco} aoRecomecar={aoRecomecar} aoFechar={voltar} />
          ) : (
            <>
              {modo === 'entrada' ? <Entrada {...grupo} aoCadastro={aoCadastro} /> : null}
              {modo === 'contagem' ? <Contagem {...grupo} /> : null}
              {modo === 'abertura' ? <Abertura {...grupo} contexto={contexto} emUso={envio.emUso} aoCadastro={aoCadastro} /> : null}
              <Pendente modo={modo} quando={envio.primeira} contexto={contexto} />
              <View ref={foco.aviso} {...(falha || comErro > 0 ? RECEBE_FOCO : {})}>
                <RegiaoViva urgente>
                  <Situacao falha={falha} comErro={comErro} />
                </RegiaoViva>
              </View>
            </>
          )}
        </View>
      </Tela>
      <SairSemSalvar aberta={saida.aberta} incerto={semResposta} aoFicar={() => setSaida({ ...saida, aberta: false })} aoSair={saida.seguir} />
    </>
  );
}

// Alterar um campo também resolve o erro que mora em outro.
const LIGADOS: Record<string, string[]> = {
  forma: ['quantidade', 'fechadas', 'fracao'],
  dia: ['dia', 'hora'],
  hora: ['dia', 'hora'],
};

// --- campos ---------------------------------------------------------------------

interface GrupoProps {
  campos: Campos;
  erros: Erros;
  alterar: Alterar;
  foco: Foco;
  ficha: DadosDaFicha;
}

function Trecho({ campo, foco, children }: { campo: ComErro; foco: Foco; children: ReactNode }) {
  return (
    <View ref={foco.trecho(campo)} {...SO_NA_WEB}>
      {children}
    </View>
  );
}

function Entrada({ campos, erros, alterar, foco, ficha, aoCadastro }: GrupoProps & { aoCadastro: () => void }) {
  const conta = contaDaEntrada(campos, ficha);
  return (
    <>
      <View style={estilo.junto}>
        <Trecho campo="embalagens" foco={foco}>
          <Numero
            ref={foco.alvo('embalagens')}
            rotulo="Embalagens"
            valor={campos.embalagens}
            aoAlterar={(embalagens) => alterar({ embalagens })}
            passo="1"
            minimo="1"
            erro={erros.embalagens}
            testID="remedio-estoque-quantidade"
          />
        </Trecho>
        <RegiaoViva>
          {conta ? (
            <Texto papel="base" forte>
              {conta}
            </Texto>
          ) : null}
        </RegiaoViva>
      </View>
      <View style={estilo.junto}>
        <Texto papel="base">{`Pelo cadastro, cada embalagem tem ${comUnidade(ficha.rendimento, ficha.unidade)}. Se a que chegou tem outro tamanho, altere antes de salvar.`}</Texto>
        <Botao rotulo="Alterar cadastro" aoTocar={aoCadastro} />
      </View>
    </>
  );
}

function Contagem(grupo: GrupoProps) {
  const { campos, erros, alterar, foco, ficha } = grupo;
  return (
    <>
      <Radio rotulo="Como contar" opcoes={palavrasDe(ficha.unidade).formas} valor={campos.forma} aoAlterar={(forma) => alterar({ forma })} />
      {campos.forma === 'quantidade' ? (
        <Trecho campo="quantidade" foco={foco}>
          <Campo
            ref={foco.alvo('quantidade')}
            rotulo={QUANTO_HA[ficha.unidade]}
            tipo="numero"
            valor={campos.quantidade}
            aoAlterar={(quantidade) => alterar({ quantidade })}
            erro={erros.quantidade}
            testID="remedio-estoque-quantidade"
          />
        </Trecho>
      ) : (
        <Frascos {...grupo} />
      )}
      <Texto papel="base">A contagem vale na hora em que você salvar. As doses dadas antes disso já estão nela.</Texto>
    </>
  );
}

function Frascos({ campos, erros, alterar, foco, ficha }: GrupoProps) {
  const palavras = palavrasDe(ficha.unidade);
  const total = totalDe('contagem', campos, ficha);
  return (
    <>
      <Trecho campo="fechadas" foco={foco}>
        <Numero
          ref={foco.alvo('fechadas')}
          rotulo={palavras.fechadas}
          valor={campos.fechadas ?? ''}
          aoAlterar={(fechadas) => alterar({ fechadas })}
          passo="1"
          erro={erros.fechadas}
          testID="remedio-estoque-quantidade"
        />
        <Texto papel="menor" cor="texto-2">
          {palavras.naoConte}
        </Texto>
      </Trecho>
      <Trecho campo="fracao" foco={foco}>
        <Radio
          ref={foco.alvo('fracao')}
          rotulo={palavras.quantoResta}
          opcoes={palavras.fracoes}
          valor={campos.fracao}
          aoAlterar={(fracao) => alterar({ fracao })}
          erro={erros.fracao}
        />
      </Trecho>
      <RegiaoViva>
        {total ? (
          <Texto papel="base" forte>
            {`Total contado: ${comUnidade(total, ficha.unidade)}`}
          </Texto>
        ) : null}
      </RegiaoViva>
    </>
  );
}

interface AberturaProps extends GrupoProps {
  contexto: Contexto;
  emUso: EmbalagemAberta | null;
  aoCadastro: () => void;
}

function Abertura({ campos, erros, alterar, foco, ficha, contexto, emUso, aoCadastro }: AberturaProps) {
  const vence = vencimentoDe(campos.dia, ficha);
  const nome = emFrasco(ficha.unidade) ? 'O frasco em uso' : 'A embalagem em uso';
  return (
    <>
      <View role="group" aria-label="Quando foi aberto" style={estilo.grupo}>
        <Texto papel="titulo" forte>
          Quando foi aberto
        </Texto>
        <Trecho campo="dia" foco={foco}>
          <Data rotulo="Dia" dia={campos.dia} aoAlterar={(dia) => alterar({ dia })} maximo={contexto.hoje} hoje={contexto.hoje} erro={erros.dia} />
        </Trecho>
        <Trecho campo="hora" foco={foco}>
          <Hora ref={foco.alvo('hora')} rotulo="Hora" hora={campos.hora} aoAlterar={(hora) => alterar({ hora })} erro={erros.hora} />
        </Trecho>
      </View>
      {vence ? (
        <RegiaoViva>
          <Texto papel="base" forte>
            {venceEscrito(vence, contexto.hoje)}
          </Texto>
        </RegiaoViva>
      ) : (
        <View style={estilo.junto}>
          <Texto papel="base">O cadastro não diz quanto dura depois de aberto. Sem isso, não há prazo nem aviso.</Texto>
          <Botao rotulo="Alterar cadastro" aoTocar={aoCadastro} />
        </View>
      )}
      <Texto papel="base">
        {emUso
          ? `${nome}, ${emFrasco(ficha.unidade) ? 'aberto' : 'aberta'} em ${momentoEscrito(emUso.aberta_em, contexto)}, deixa de estar em uso. A abertura não altera o saldo.`
          : 'A abertura não altera o saldo.'}
      </Texto>
    </>
  );
}

function venceEscrito(dia: string, hoje: string): string {
  return `${dia < hoje ? 'Venceu' : 'Vence'} em ${diaEscrito(dia, hoje)}`;
}

// Enquanto uma tentativa está sem resposta, a próxima leva o instante da primeira.
function Pendente({ modo, quando, contexto }: { modo: Modo; quando: string | null; contexto: Contexto }) {
  if (quando === null) return null;
  if (modo === 'abertura') return <Texto papel="base">Uma tentativa anterior pode ter salvado a abertura. Confira a ficha do remédio.</Texto>;
  const tentativa = `A tentativa de ${momentoEscrito(quando, contexto)}, pode ter salvado.`;
  return (
    <Texto papel="base">
      {modo === 'entrada'
        ? `${tentativa} Salvar de novo confere, e vale para aquela hora.`
        : `${tentativa} Salvar de novo confere, e a contagem vale para aquela hora. Se contou outra vez depois dela, saia e comece outra contagem.`}
    </Texto>
  );
}

function Situacao({ falha, comErro }: { falha: Falha | null; comErro: number }) {
  if (comErro > 0) return <AvisoDeCampos quantos={comErro} />;
  if (!falha) return null;
  return (
    <Aviso tipo="atraso" titulo={falha.titulo}>
      {falha.frase}
    </Aviso>
  );
}

interface ResultadoProps {
  contada: Contada;
  contexto: Contexto;
  foco: Foco;
  aoRecomecar: () => void;
  aoFechar: () => void;
}

function Resultado({ contada: { gravada, quando, aviso }, contexto, foco, aoRecomecar, aoFechar }: ResultadoProps) {
  const { unidade } = contexto;
  const antes = saldoAntes(gravada);
  return (
    <View testID="remedio-estoque-resultado" style={estilo.grupo}>
      <View ref={foco.resultado} {...RECEBE_FOCO}>
        <Texto papel="titulo" forte>
          Contagem salva
        </Texto>
      </View>
      {aviso ? (
        <Aviso tipo="atraso" titulo={aviso.titulo} acao={{ rotulo: 'Contar de novo', aoTocar: aoRecomecar }}>
          {aviso.frase}
        </Aviso>
      ) : null}
      <Ficha
        pares={[
          { rotulo: 'Contado', valor: comUnidade(gravada.quantidade, unidade) },
          { rotulo: 'O app tinha', valor: antes && comSinal(antes, unidade) },
          { rotulo: 'Diferença', valor: diferencaEscrita(gravada.diferenca, unidade) },
          { rotulo: 'Vale desde', valor: momentoEscrito(quando, contexto) },
        ]}
      />
      <Botao tipo="cheio" rotulo="Ver a ficha" aoTocar={aoFechar} />
    </View>
  );
}

// --- foco -----------------------------------------------------------------------

type Destino = ComErro | 'aviso' | 'resultado';
type Foco = ReturnType<typeof usarFocoDoEstoque>;

function usarFocoDoEstoque() {
  const rolagem = useRef<RolagemDaTela>(null);
  const aviso = useRef<View>(null);
  const resultado = useRef<View>(null);
  const alvos = useRef<Partial<Record<ComErro, Focavel | null>>>({});
  const trechos = useRef<Partial<Record<ComErro, View | null>>>({});
  const pendente = useRef<Destino | null>(null);
  const emFoco = useRef(false);
  const [pedido, setPedido] = useState(0);

  const cumprir = useCallback(() => {
    const destino = pendente.current;
    // Com outra tela por cima, o foco é dela.
    if (!destino || !emFoco.current) return;
    pendente.current = null;
    if (destino === 'aviso') {
      if (aviso.current) rolagem.current?.irAte(aviso.current);
    } else if (destino === 'resultado') {
      if (resultado.current) focarTrecho(resultado.current);
    } else focarCampo(alvos.current[destino], trechos.current[destino], rolagem.current);
  }, []);
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      cumprir();
      return () => {
        emFoco.current = false;
      };
    }, [cumprir]),
  );
  // Depois de a mensagem entrar na tela.
  useEffect(cumprir, [cumprir, pedido]);

  const [registrar] = useState(() => ({
    alvo: (campo: ComErro) => (elemento: Focavel | null) => void (alvos.current[campo] = elemento),
    trecho: (campo: ComErro) => (elemento: View | null) => void (trechos.current[campo] = elemento),
  }));
  return {
    ...registrar,
    rolagem,
    aviso,
    resultado,
    emFoco,
    irA: (destino: Destino) => {
      pendente.current = destino;
      setPedido((antes) => antes + 1);
    },
  };
}

function focarCampo(alvo: Focavel | null | undefined, trecho: View | null | undefined, rolagem: RolagemDaTela | null) {
  // No aparelho, o foco num botão não rola a tela até ele.
  if (Platform.OS !== 'web' && trecho) rolagem?.irAte(trecho);
  // O seletor de dia não aceita foco por código: o trecho em volta dele aceita.
  if (alvo) alvo.focus();
  else if (trecho) focarTrecho(trecho);
  // Na web, o foco rola só até o campo caber, e a mensagem embaixo dele ficaria fora da vista.
  if (Platform.OS === 'web') (trecho as unknown as { scrollIntoView?: (opcoes: object) => void } | null)?.scrollIntoView?.({ block: 'center' });
}

// --- envio ----------------------------------------------------------------------

interface DadosDoEnvio {
  ficha: DadosDaFicha;
  modo: Modo;
  campos: Campos;
  contexto: Contexto;
  foco: Foco;
  setErros: (erros: Erros) => void;
}

function usarEnvio({ ficha, modo, campos, contexto, foco, setErros }: DadosDoEnvio) {
  const { id: paciente } = usarPaciente();
  const roteador = useRouter();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  // Um id por preenchimento: tentar de novo não conta duas vezes.
  const [id, setId] = useState(novoId);
  // O corpo de cada tentativa sem resposta. O servidor pode ter gravado qualquer uma.
  const [incertos, setIncertos] = useState<string[]>([]);
  // Instante da primeira tentativa sem resposta. As próximas levam o mesmo.
  const [primeira, setPrimeira] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [contada, setContada] = useState<Contada | null>(null);
  const [salvo, setSalvo] = useState(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const concluir = usarConclusao(() => roteador.dismissTo(rotaDaFicha(ficha.id)));
  // O frasco gravado por uma tentativa daqui não impede a repetição dela.
  const emUso = ficha.embalagem_aberta?.id === id ? null : ficha.embalagem_aberta;

  function mostrarErros(erros: Erros) {
    setErros(erros);
    const primeiro = naTela(modo, campos.forma).find((campo) => erros[campo]);
    if (primeiro) foco.irA(primeiro);
  }

  async function enviar() {
    if (travado.current) return;
    setFalha(null);
    const agora = new Date().toISOString();
    const lido = ler(modo, campos, ficha, { fuso: contexto.fuso, agora, emUso });
    if ('erros' in lido) return mostrarErros(lido.erros);
    travado.current = true;
    // No Android, o toque no botão não tira o foco do campo.
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setErros({});
    setEnviando(true);
    const quando = primeira ?? agora;
    const rota = `/api/pacientes/${encodeURIComponent(paciente)}/remedios/${encodeURIComponent(ficha.id)}/${CAMINHO[modo]}`;
    try {
      const gravado = await pedir<unknown>('POST', rota, { id, ...lido.corpo, ...(modo === 'abertura' ? {} : { ocorrido_em: quando }) });
      receber(gravado, lido, quando);
    } catch (erro) {
      recusar(erro, lido, quando);
    }
    // Sem resposta, o servidor pode ter gravado: a ficha confere.
    for (const chave of MUDAM_COM_O_ESTOQUE) void consultas.invalidateQueries({ queryKey: [paciente, chave] });
  }

  // Depois de gravar, a trava fica: não há mais o que enviar deste preenchimento.
  function receber(gravado: unknown, pedido: Pedido, quando: string) {
    // O dia pode ter virado desde a última vez que a tela olhou o relógio.
    const hoje = diaEHora(new Date().toISOString(), contexto.fuso).dia;
    const outroPedido = incertos.some((anterior) => anterior !== JSON.stringify(pedido.corpo));
    const resposta = { pedido, outroPedido, quando, contexto: { ...contexto, hoje } };
    if (modo === 'contagem') receberContagem(contadaDe(gravado as ContagemGravada, resposta));
    else {
      const dito =
        modo === 'entrada'
          ? ditoDaEntrada(gravado as EntradaGravada, saldoEscrito({ ...ficha, saldo: (gravado as EntradaGravada).saldo }), resposta)
          : ditoDaAbertura(gravado as EmbalagemAberta, resposta, (dia) => venceEscrito(dia, hoje));
      mostraRecado(dito.texto, dito.atraso ? 'atraso' : 'feito');
      concluir();
    }
    setEnviando(false);
    setSalvo(true);
  }

  function receberContagem(nova: Contada) {
    setContada(nova);
    foco.irA('resultado');
    const diferenca = diferencaEscrita(nova.gravada.diferenca, ficha.unidade);
    const aviso = nova.aviso ? ` ${nova.aviso.titulo}.` : '';
    avisarDeFora(`Contagem de ${ficha.nome} salva: ${diferenca}.${aviso}`, nova.aviso ? 'atraso' : 'feito');
  }

  function recusar(erro: unknown, { corpo }: Pedido, quando: string) {
    travado.current = false;
    setEnviando(false);
    const duvida = deixaDuvida(erro);
    // Id de outro envio, ou instante que o servidor nunca aceita: nenhuma tentativa daqui gravou.
    const nenhumaGravou = éIdEmUso(erro) || éRelogio(erro);
    const incerto = duvida || (incertos.length > 0 && !nenhumaGravou);
    if (éIdEmUso(erro)) setId(novoId());
    if (duvida) setIncertos([...incertos, JSON.stringify(corpo)]);
    else if (!incerto) setIncertos([]);
    setPrimeira(incerto ? quando : null);
    const recusados = errosDaRecusa(erro, naTela(modo, campos.forma));
    const nova = falhaDoEnvio(erro, incerto);
    if (Object.keys(recusados).length > 0) mostrarErros(recusados);
    else {
      setFalha(nova);
      foco.irA('aviso');
    }
    const oQue = `${NO_RECADO[modo]} de ${ficha.nome}`;
    avisarDeFora(incerto ? `Não deu para saber se salvou ${oQue}. Confira a ficha.` : `Não salvou ${oQue}. ${nova.titulo === 'Não salvou' ? 'Tente de novo.' : `${nova.titulo}.`}`, 'atraso');
  }

  // Quem já saiu não vê o resultado na tela.
  function avisarDeFora(texto: string, tipo: 'feito' | 'atraso') {
    if (!foco.emFoco.current) mostraRecado(texto, tipo);
  }

  return { emUso, enviando, travado, falha, primeira, semResposta: incertos.length > 0, contada, salvo, enviar };
}

// O envio pode terminar com a pessoa já em outra tela, e navegar ali fecharia a tela dela. Se esta
// tela só ficou atrás de outra, a volta para cá é que segue adiante.
function usarConclusao(seguir: () => void) {
  const emFoco = useRef(false);
  const pronta = useRef(false);
  const seguirAtual = useRef(seguir);
  useEffect(() => {
    seguirAtual.current = seguir;
  });
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      if (pronta.current) seguirAtual.current();
      return () => {
        emFoco.current = false;
      };
    }, []),
  );
  return () => {
    pronta.current = true;
    if (emFoco.current) seguirAtual.current();
  };
}

// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };
// Em volta de controles, `accessible` juntaria todos num elemento só no Android.
const SO_NA_WEB = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : {};

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[6] },
  grupo: { gap: tokens.espaco[4] },
  junto: { gap: tokens.espaco[2] },
});
