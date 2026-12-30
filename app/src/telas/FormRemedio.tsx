import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { BackHandler, Keyboard, Platform, Pressable, StyleSheet, View, type TextInput } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { usarCatalogo, usarRemedios } from '../api/consultas';
import type { components } from '../api/tipos';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Caixa } from '../componentes/Caixa';
import { Campo } from '../componentes/Campo';
import { usarFoco } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { motivoDeNaoLer } from '../componentes/Numero';
import { usarRecado } from '../componentes/Recado';
import { Recolhivel } from '../componentes/Recolhivel';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Seletor, normalizar, type OpcaoSeletor } from '../componentes/Seletor';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaEHora } from '../formato/tempo';
import { compararQuantidade, comUnidade, lerQuantidade, mostrarQuantidade } from '../formato/quantidade';
import { RendimentoForaDoContrato, rendimentoDeGotas } from '../formato/rendimento';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Alergias } from './Alergias';
import { AvisoDeCampos } from './AvisoDeCampos';
import { paradosDe, quandoParou, type RemedioParado } from './parada';

type Remedio = components['schemas']['Remedio'];
type FichaDoRemedio = components['schemas']['FichaDoRemedio'];
type RemedioAlterado = components['schemas']['RemedioAlterado'];
type DadosDoRemedio = Omit<RemedioAlterado, 'motivo'>;
type ItemDoCatalogo = components['schemas']['ItemDoCatalogo'];
type Unidade = components['schemas']['Unidade'];
type Via = components['schemas']['Via'];

export interface FormRemedioProps {
  // Presente na alteração.
  remedio?: Remedio;
  aoSalvar: (ficha: FichaDoRemedio) => void;
}

type Campos = {
  nome: string;
  unidade: Unidade | null;
  via: Via | null;
  volume: string;
  gotasPorMl: string;
  rendimento: string;
  validade: string;
  exigeReceita: boolean;
  // `null` enquanto vale o prazo padrão, que segue a caixa de receita.
  prazo: string | null;
  saldoMinimo: string;
  motivo: string;
};
type Alterar = (parcial: Partial<Campos>) => void;
type ComErro = Exclude<keyof Campos, 'exigeReceita'>;
type Erros = Partial<Record<ComErro, string>>;
type Falha = { titulo: string; frase: string };
// `scrollIntoView` só existe na web, onde o elemento é o do navegador.
type Focavel = { focus(): void; scrollIntoView?(opcoes: { block: 'center' }): void };
type Alvo = (campo: ComErro) => (elemento: Focavel | null) => void;

// Na ordem da tela, para o foco ir ao primeiro.
const ORDEM: ComErro[] = ['nome', 'unidade', 'via', 'volume', 'gotasPorMl', 'rendimento', 'validade', 'prazo', 'saldoMinimo', 'motivo'];
// No cadastro novo, ficam em `Mais opções`.
const RECOLHIDOS: ComErro[] = ['validade', 'prazo', 'saldoMinimo'];
const TAMANHO_DO_NOME = 200;
const TAMANHO_DO_MOTIVO = 500;
const MAXIMO_DE_DIAS = 3650;
// O contrato não traz teto para as doses. Nove dígitos cabem no inteiro do banco.
const MAXIMO_DE_DOSES = 999_999_999;
const LETRAS_DA_BUSCA = { minimo: 3, maximo: 100 };
const ATRASO_DA_BUSCA_MS = 300;

const UNIDADES: OpcaoSeletor<Unidade>[] = [
  { valor: 'comprimido', rotulo: 'Comprimido' },
  { valor: 'gota', rotulo: 'Gota' },
  { valor: 'ml', rotulo: 'ml' },
  { valor: 'ui', rotulo: 'UI', apoio: 'Unidade internacional' },
];
const EM_UNIDADE: Record<Exclude<Unidade, 'gota'>, string> = { comprimido: 'comprimidos', ml: 'ml', ui: 'UI' };
const VIAS: OpcaoSeletor<Via>[] = [
  { valor: 'oral', rotulo: 'Boca' },
  { valor: 'sublingual', rotulo: 'Embaixo da língua' },
  { valor: 'injetavel', rotulo: 'Injeção' },
  { valor: 'topica', rotulo: 'Pele' },
  { valor: 'ocular', rotulo: 'Olho' },
  { valor: 'nasal', rotulo: 'Nariz' },
  { valor: 'otologica', rotulo: 'Ouvido' },
  { valor: 'inalatoria', rotulo: 'Inalação' },
  { valor: 'retal', rotulo: 'Reto' },
  { valor: 'outra', rotulo: 'Outra' },
];

// O app nunca calcula dose, e o total em gotas não pode parecer uma.
const USO_DO_RENDIMENTO = 'Serve só para a conta do estoque. A dose é a da receita.';
const RECUSA_DO_CAMPO = 'O servidor não aceitou este valor. Confira e salve de novo.';
const UNIDADE_TRAVADA = 'Este remédio já tem dose cadastrada ou movimento de estoque nesta unidade. Para usar outra, cadastre outro remédio.';

export function FormRemedio({ remedio, aoSalvar }: FormRemedioProps) {
  const { id: paciente, fuso } = usarPaciente();
  const roteador = useRouter();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const [partida] = useState(() => camposDe(remedio));
  const [campos, setCampos] = useState<Campos>(partida);
  const [erros, setErros] = useState<Erros>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [tentativas, setTentativas] = useState(0);
  const [enviando, setEnviando] = useState(false);
  const [maisOpcoes, setMaisOpcoes] = useState(false);
  const [confirmaSaida, setConfirmaSaida] = useState(false);
  // Aonde a saída com "Voltar a usar" leva, quando a pessoa já preencheu algo além do nome.
  const [irPara, setIrPara] = useState<string | null>(null);
  // Nome que a pessoa mandou cadastrar mesmo parado. O aviso não volta para ele.
  const [ignorado, setIgnorado] = useState<string | null>(null);
  // Alguma tentativa ficou sem resposta, e o servidor pode ter gravado.
  const [semResposta, setSemResposta] = useState(false);
  // Um id por preenchimento: tentar de novo não cadastra duas vezes.
  const [idNovo] = useState(novoId);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const rolagem = useRef<RolagemDaTela>(null);
  const aviso = useRef<View>(null);
  const alvos = useRef<Partial<Record<ComErro, Focavel | null>>>({});
  const trechos = useRef<Partial<Record<ComErro, View | null>>>({});
  const alvo: Alvo = (campo) => (elemento) => {
    alvos.current[campo] = elemento;
  };
  const pedeMotivo = remedio !== undefined && mudouAlemDoNome(campos, partida);
  const primeiroErro = useRef<ComErro | undefined>(undefined);
  const { concluir, emFoco } = usarConclusao(aoSalvar);

  const preencheu = (Object.keys(partida) as (keyof Campos)[]).some((campo) => campos[campo] !== partida[campo]);
  const voltar = () => roteador.dismissTo(remedio ? `/remedios/${encodeURIComponent(remedio.id)}` : '/remedios');
  const parados = paradosDe(usarRemedios(paciente).data);
  // Só no cadastro: na alteração, o nome já é o do remédio.
  const parado = remedio ? undefined : paradoDoNome(parados, campos.nome);
  const avisoDoParado = parado && ignorado !== chaveDoNome(campos.nome) ? parado : undefined;
  // O botão tocado some, então o foco volta ao nome.
  const cadastrarOutro = () => {
    setIgnorado(chaveDoNome(campos.nome));
    alvos.current.nome?.focus();
  };
  const voltarAFicha = (id: string) => {
    const rota = `/remedios/${encodeURIComponent(id)}`;
    if (!mudouAlemDoNome(campos, partida)) return roteador.replace(rota);
    setIrPara(rota);
    setConfirmaSaida(true);
  };

  function sair() {
    if (travado.current) {
      mostraRecado('O envio continua. Veja o resultado em Remédios.', 'andamento');
      voltar();
    } else if (preencheu) setConfirmaSaida(true);
    else voltar();
  }
  usarVoltarDoAndroid(preencheu || enviando, sair);
  usarFecharDaAba(preencheu);

  // O aviso entra no fim de um formulário longo, e a ação fica fixa embaixo.
  useEffect(() => {
    if (falha && emFoco.current && aviso.current) rolagem.current?.irAte(aviso.current);
  }, [falha, emFoco]);

  // Durante o envio nada muda: o que está na tela é o que foi enviado.
  const alterar: Alterar = (parcial) => {
    if (travado.current) return;
    setCampos((atuais) => ({ ...atuais, ...parcial }));
    const corrigidos = Object.keys(parcial);
    // O erro do total mora em gotas por ml, e corrigir só o volume também o resolve.
    if (parcial.volume !== undefined && !erroDeQuantidade(campos.gotasPorMl)) corrigidos.push('gotasPorMl');
    setErros((atuais) => semErros(atuais, corrigidos));
  };

  function alterarUnidade(unidade: Unidade) {
    if (unidade === campos.unidade) return;
    // "30" comprimidos não viram 30 ml calados. A unidade de partida traz o valor dela de volta.
    alterar({ unidade, rendimento: unidade === partida.unidade ? partida.rendimento : '', volume: '', gotasPorMl: '' });
  }

  function mostrarErros(novos: Erros) {
    setErros(novos);
    setTentativas((antes) => antes + 1);
    primeiroErro.current = ORDEM.find((campo) => novos[campo]);
    if (RECOLHIDOS.some((campo) => novos[campo])) setMaisOpcoes(true);
  }

  // Depois do desenho: o campo com erro pode estar num grupo que acabou de abrir.
  useEffect(() => {
    const primeiro = primeiroErro.current;
    primeiroErro.current = undefined;
    // Com outra tela por cima, o foco é dela.
    if (!primeiro || !emFoco.current) return;
    // No aparelho, o foco num botão não rola a tela até ele.
    const trecho = trechos.current[primeiro];
    if (Platform.OS !== 'web' && trecho) rolagem.current?.irAte(trecho);
    alvos.current[primeiro]?.focus();
    // Na web, o foco rola só até o campo caber, e a mensagem embaixo dele ficaria atrás da ação fixa.
    if (Platform.OS === 'web') alvos.current[primeiro]?.scrollIntoView?.({ block: 'center' });
  }, [tentativas, emFoco]);

  async function salvar() {
    if (travado.current) return;
    // Com o aviso aberto, o cadastro espera a pessoa escolher entre voltar e cadastrar outro.
    if (avisoDoParado) return void alvos.current.nome?.focus();
    setFalha(null);
    const lido = ler(campos, remedio, pedeMotivo);
    if ('erros' in lido) return mostrarErros(lido.erros);
    if (remedio && !pedeMotivo && lido.dados.nome === remedio.nome) return setFalha(NADA_MUDOU);
    travado.current = true;
    // No Android, o toque em salvar não tira o foco do campo.
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setEnviando(true);
    setErros({});
    const rota = `/api/pacientes/${encodeURIComponent(paciente)}/remedios`;
    try {
      const ficha = remedio
        ? await pedir<FichaDoRemedio>('PUT', `${rota}/${encodeURIComponent(remedio.id)}`, { ...lido.dados, ...(pedeMotivo ? { motivo: campos.motivo.trim() } : {}) })
        : await pedir<FichaDoRemedio>('POST', rota, { ...lido.dados, id: idNovo });
      receber(ficha, lido.dados);
    } catch (erro) {
      recusar(erro, lido.dados.nome);
    }
    // Sem resposta, o servidor pode ter gravado: a lista confere.
    void consultas.invalidateQueries({ queryKey: [paciente, 'remedios'] });
  }

  function receber(ficha: FichaDoRemedio, dados: DadosDoRemedio) {
    // O id repetido devolve o que a primeira tentativa gravou, e não o que a pessoa mudou depois dela.
    if (!remedio && semResposta && !mesmosDados(ficha, dados)) {
      mostraRecado('A primeira tentativa já tinha cadastrado o remédio. O que você mudou depois não entrou. Confira a ficha.', 'atraso');
    } else mostraRecado(remedio ? 'Remédio alterado' : 'Remédio cadastrado');
    concluir(ficha);
  }

  function recusar(erro: unknown, nome: string) {
    travado.current = false;
    setEnviando(false);
    // A recusa de agora não desfaz a dúvida de uma tentativa anterior.
    const incerto = semResposta || deixaDuvida(erro);
    setSemResposta(incerto);
    // O motivo só falta a quem corrigiu o nome quando outra pessoa mudou outro dado no meio.
    const outraMudou = !pedeMotivo && erro instanceof FalhaDaApi && erro.codigo === 'entrada_invalida' && erro.detalhe === 'motivo';
    const recusados = outraMudou ? {} : errosDaRecusa(erro, campos.unidade);
    if (outraMudou) setFalha(outraPessoaMudou(nome));
    else if (Object.keys(recusados).length === 0) setFalha(incerto ? falhaIncerta(!remedio) : FALHA_COMUM);
    mostrarErros(recusados);
    // Quem já saiu não vê o erro da tela.
    if (emFoco.current) return;
    mostraRecado(incerto ? `Não deu para saber se ${nome} foi salvo. Confira em Remédios.` : `Não salvou: ${nome}. Confira em Remédios.`, 'atraso');
  }

  return (
    <>
      <Tela
        titulo={remedio ? 'Corrigir nome ou dados' : 'Cadastrar remédio'}
        volta={{ rotulo: remedio ? 'Ficha do remédio' : 'Remédios', aoTocar: sair }}
        formulario
        rolagem={rolagem}
        acao={<Botao tipo="cheio" rotulo="Salvar remédio" ocupado={enviando} aoTocar={() => void salvar()} testID="remedio-form-acao" />}
      >
        <Alergias paciente={paciente} />
        <View style={estilo.pilha} aria-busy={enviando}>
          <CampoNome
            campos={campos}
            erro={erros.nome}
            alterar={alterar}
            alvo={alvo}
            aviso={avisoDoParado && { parado: avisoDoParado, fuso, voltar: () => voltarAFicha(avisoDoParado.id), outro: cadastrarOutro }}
          />
          <View ref={(trecho) => void (trechos.current.unidade = trecho)} testID="remedio-form-unidade">
            <Seletor
              ref={alvo('unidade')}
              rotulo="Unidade"
              opcoes={UNIDADES}
              valor={campos.unidade}
              aoAlterar={alterarUnidade}
              erro={erros.unidade}
            />
          </View>
          <View ref={(trecho) => void (trechos.current.via = trecho)}>
            <Seletor ref={alvo('via')} rotulo="Como é dado" opcoes={VIAS} valor={campos.via} aoAlterar={(via) => alterar({ via })} erro={erros.via} />
          </View>
          <Rendimento campos={campos} erros={erros} alterar={alterar} alvo={alvo} guardado={totalGuardado(campos, remedio)} />
          {remedio ? (
            <Prazos campos={campos} erros={erros} alterar={alterar} alvo={alvo} />
          ) : (
            <Recolhivel
              titulo="Mais opções"
              apoio="Receita, validade depois de aberto e aviso de compra"
              aberto={maisOpcoes}
              aoAlternar={() => setMaisOpcoes(!maisOpcoes)}
              testID="remedio-form-mais"
            >
              <View style={estilo.pilha}>
                <Prazos campos={campos} erros={erros} alterar={alterar} alvo={alvo} />
              </View>
            </Recolhivel>
          )}
          {pedeMotivo ? (
            <Campo
              ref={alvo('motivo')}
              rotulo="Motivo"
              valor={campos.motivo}
              aoAlterar={(motivo) => alterar({ motivo })}
              linhas={2}
              apoio="Por que você está mudando estes dados. Fica no histórico do remédio."
              erro={erros.motivo}
            />
          ) : null}
          <View ref={aviso} {...(falha ? RECEBE_FOCO : {})}>
            <RegiaoViva urgente>
              <Motivo key={tentativas} comErro={Object.values(erros).filter(Boolean).length} falha={falha} />
            </RegiaoViva>
          </View>
        </View>
      </Tela>
      <SairSemSalvar
        aberta={confirmaSaida}
        incerto={semResposta}
        aoFicar={() => {
          setConfirmaSaida(false);
          setIrPara(null);
        }}
        aoSair={() => (irPara ? roteador.replace(irPara) : voltar())}
      />
    </>
  );
}

interface GrupoProps {
  campos: Campos;
  erros: Erros;
  alterar: Alterar;
  alvo: Alvo;
}

interface AvisoDoParado {
  parado: RemedioParado;
  fuso: string;
  voltar: () => void;
  outro: () => void;
}

function CampoNome({ campos, erro, alterar, alvo, aviso }: Omit<GrupoProps, 'erros'> & { erro?: string; aviso?: AvisoDoParado }) {
  const campo = useRef<TextInput>(null);
  // O nome que já veio pronto, da ficha ou do catálogo, não abre a lista.
  const [pronto, setPronto] = useState(campos.nome);
  const guardar: Ref<TextInput> = (elemento) => {
    campo.current = elemento;
    alvo('nome')(elemento);
  };
  return (
    <View style={estilo.junto}>
      <Campo
        ref={guardar}
        testID="remedio-form-nome"
        rotulo="Nome"
        valor={campos.nome}
        aoAlterar={(nome) => {
          alterar({ nome });
          setPronto('');
        }}
        apoio="Como está na caixa, com a dosagem."
        erro={erro}
      />
      {aviso ? <AvisoDeParado {...aviso} /> : null}
      {campos.nome === pronto ? null : (
        <Catalogo
          texto={campos.nome.trim()}
          aoEscolher={(nome) => {
            alterar({ nome });
            setPronto(nome);
            // A opção tocada some, e o foco precisa de lugar. No aparelho, o teclado só atrapalharia.
            if (Platform.OS === 'web') campo.current?.focus();
            else Keyboard.dismiss();
          }}
        />
      )}
    </View>
  );
}

// O aviso fica no fim do bloco do nome, e a lista do catálogo vem depois dele.
function AvisoDeParado({ parado, fuso, voltar, outro }: AvisoDoParado) {
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  return (
    <RegiaoViva>
      <View testID="remedio-form-parado" style={estilo.junto}>
        <Aviso tipo="marca" titulo="Este remédio está parado.">
          {`Parou de ser usado ${quandoParou(parado.parada, { fuso, hoje })}, por ${parado.parada.autor.nome}.`}
        </Aviso>
        <Botao tipo="contorno" rotulo="Voltar a usar" aoTocar={voltar} testID="remedio-form-voltar" />
        <Botao tipo="contorno" rotulo="Cadastrar outro" aoTocar={outro} testID="remedio-form-outro" />
      </View>
    </RegiaoViva>
  );
}

function Catalogo({ texto, aoEscolher }: { texto: string; aoEscolher: (nome: string) => void }) {
  const [busca, setBusca] = useState('');
  useEffect(() => {
    const relogio = setTimeout(() => setBusca(texto), ATRASO_DA_BUSCA_MS);
    return () => clearTimeout(relogio);
  }, [texto]);
  const letras = [...texto].length;
  // Resultado de um texto que já mudou não aparece.
  if (busca !== texto || letras < LETRAS_DA_BUSCA.minimo || letras > LETRAS_DA_BUSCA.maximo) return null;
  return <Achados busca={busca} aoEscolher={aoEscolher} />;
}

function Achados({ busca, aoEscolher }: { busca: string; aoEscolher: (nome: string) => void }) {
  const consulta = usarCatalogo(busca);
  const itens = consulta.data?.itens ?? [];
  return (
    <View testID="remedio-form-catalogo">
      <RegiaoViva>
        <Texto papel="menor" cor="texto-2">
          {fraseDoCatalogo(consulta, itens.length)}
        </Texto>
      </RegiaoViva>
      {itens.map((item) => (
        <OpcaoDoCatalogo key={item.ean} item={item} aoTocar={() => aoEscolher(item.nome)} />
      ))}
    </View>
  );
}

function fraseDoCatalogo({ data, isError, fetchStatus }: ReturnType<typeof usarCatalogo>, quantos: number): string {
  if (quantos > 0) return `${quantos === 1 ? '1 nome' : `${quantos} nomes`} no catálogo. Escolha um ou continue escrevendo.`;
  if (data) return 'Nenhum nome no catálogo. O nome que você escreveu também vale.';
  if (isError || fetchStatus === 'paused') return 'Não deu para consultar o catálogo. O nome que você escreveu também vale.';
  return 'Procurando no catálogo.';
}

function OpcaoDoCatalogo({ item, aoTocar }: { item: ItemDoCatalogo; aoTocar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const apoio = [item.substancia, item.forma].filter(Boolean).join(', ');
  return (
    <Pressable
      testID="remedio-form-opcao"
      role="button"
      aria-label={[item.nome, apoio].filter(Boolean).join('. ')}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.opcao, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <Texto papel="base">{item.nome}</Texto>
      {apoio ? (
        <Texto papel="menor" cor="texto-2">
          {apoio}
        </Texto>
      ) : null}
    </Pressable>
  );
}

function Rendimento({ campos, erros, alterar, alvo, guardado }: GrupoProps & { guardado?: string }) {
  if (campos.unidade === null) {
    return (
      <View style={estilo.junto}>
        <Texto papel="menor" forte>
          Quanto vem na embalagem
        </Texto>
        <Texto papel="menor" cor="texto-2">
          Escolha a unidade primeiro.
        </Texto>
      </View>
    );
  }
  if (campos.unidade !== 'gota') {
    return (
      <Campo
        ref={alvo('rendimento')}
        rotulo={`Quanto vem na embalagem, em ${EM_UNIDADE[campos.unidade]}`}
        tipo="numero"
        valor={campos.rendimento}
        aoAlterar={(rendimento) => alterar({ rendimento })}
        apoio={USO_DO_RENDIMENTO}
        erro={erros.rendimento}
      />
    );
  }
  const total = totalDeGotas(campos);
  return (
    <View role="group" aria-label="Quanto vem na embalagem" style={estilo.grupo}>
      <Texto papel="titulo" forte>
        Quanto vem na embalagem
      </Texto>
      <Texto papel="menor" cor="texto-2">
        {USO_DO_RENDIMENTO}
      </Texto>
      <Campo
        ref={alvo('volume')}
        rotulo="Volume do frasco, em ml"
        tipo="numero"
        valor={campos.volume}
        aoAlterar={(volume) => alterar({ volume })}
        erro={erros.volume}
      />
      <Campo
        ref={alvo('gotasPorMl')}
        rotulo="Gotas por ml"
        tipo="numero"
        valor={campos.gotasPorMl}
        aoAlterar={(gotasPorMl) => alterar({ gotasPorMl })}
        apoio="Copie da bula. O número muda de um remédio para outro."
        erro={erros.gotasPorMl}
      />
      <RegiaoViva>
        {guardado ? (
          <Texto papel="base">{`O frasco rende ${comUnidade(guardado, 'gota')}. Para mudar, preencha os dois campos.`}</Texto>
        ) : total ? (
          <Texto papel="base" forte>{`O frasco rende ${comUnidade(total, 'gota')}`}</Texto>
        ) : null}
      </RegiaoViva>
    </View>
  );
}

function Prazos({ campos, erros, alterar, alvo }: GrupoProps) {
  return (
    <>
      <Campo
        ref={alvo('validade')}
        rotulo="Validade depois de aberto, em dias"
        tipo="numero"
        valor={campos.validade}
        aoAlterar={(validade) => alterar({ validade })}
        apoio="Opcional. Copie da bula ou da caixa."
        erro={erros.validade}
      />
      <Caixa rotulo="Exige receita" marcada={campos.exigeReceita} aoAlterar={(exigeReceita) => alterar({ exigeReceita })} />
      <Campo
        ref={alvo('prazo')}
        rotulo="Avisar a compra com quantos dias"
        tipo="numero"
        valor={prazoMostrado(campos)}
        aoAlterar={(novo) => alterar({ prazo: novo === prazoPadrao(campos.exigeReceita) ? null : novo })}
        apoio="Quantos dias antes de o remédio acabar."
        erro={erros.prazo}
      />
      <Campo
        ref={alvo('saldoMinimo')}
        rotulo="Avisar com quantas doses restantes"
        tipo="numero"
        valor={campos.saldoMinimo}
        aoAlterar={(saldoMinimo) => alterar({ saldoMinimo })}
        apoio="Opcional. Só para remédio dado se necessário."
        erro={erros.saldoMinimo}
      />
    </>
  );
}

function Motivo({ comErro, falha }: { comErro: number; falha: Falha | null }) {
  if (comErro > 0) return <AvisoDeCampos quantos={comErro} />;
  if (falha) return <Aviso tipo="atraso" titulo={falha.titulo}>{falha.frase}</Aviso>;
  return null;
}

export function SairSemSalvar({ aberta, incerto, aoFicar, aoSair }: { aberta: boolean; incerto: boolean; aoFicar: () => void; aoSair: () => void }) {
  return (
    <Folha aberta={aberta} titulo="Sair sem salvar?" aoFechar={aoFicar}>
      <View style={estilo.grupo}>
        <Texto papel="base">
          {incerto ? 'Não deu para saber se salvou. Confira em Remédios antes de preencher de novo.' : 'O que você preencheu não foi salvo.'}
        </Texto>
        <Botao tipo="cheio" rotulo="Continuar aqui" aoTocar={aoFicar} />
        <Botao
          tipo="contorno"
          rotulo="Sair sem salvar"
          aoTocar={() => {
            aoFicar();
            aoSair();
          }}
        />
      </View>
    </Folha>
  );
}

// Igual quer dizer sem diferença de caixa, acento, espaço nas pontas ou espaço repetido.
function chaveDoNome(nome: string): string {
  return normalizar(nome).trim().split(/\s+/).join(' ');
}

// Com dois parados de mesmo nome, vale o que parou por último.
function paradoDoNome(parados: RemedioParado[], nome: string): RemedioParado | undefined {
  const chave = chaveDoNome(nome);
  return parados
    .filter((remedio) => chaveDoNome(remedio.nome) === chave)
    .sort((antes, depois) => Date.parse(depois.parada.parado_em) - Date.parse(antes.parada.parado_em))[0];
}

function prazoPadrao(exigeReceita: boolean): string {
  return exigeReceita ? '20' : '10';
}

function prazoMostrado({ prazo, exigeReceita }: Campos): string {
  return prazo ?? prazoPadrao(exigeReceita);
}

function camposDe(remedio?: Remedio): Campos {
  const prazo = remedio ? String(remedio.prazo_aviso_dias) : null;
  const exigeReceita = remedio?.exige_receita ?? false;
  return {
    nome: remedio?.nome ?? '',
    unidade: remedio?.unidade ?? null,
    via: remedio?.via ?? null,
    volume: '',
    gotasPorMl: '',
    rendimento: remedio && remedio.unidade !== 'gota' ? mostrarQuantidade(remedio.rendimento) : '',
    validade: textoDe(remedio?.validade_aberto_dias),
    exigeReceita,
    prazo: prazo === prazoPadrao(exigeReceita) ? null : prazo,
    saldoMinimo: textoDe(remedio?.saldo_minimo_doses),
    motivo: '',
  };
}

// Só o nome dispensa o motivo.
function mudouAlemDoNome(campos: Campos, partida: Campos): boolean {
  return (Object.keys(partida) as (keyof Campos)[]).some((campo) => campo !== 'nome' && campo !== 'motivo' && campos[campo] !== partida[campo]);
}

function textoDe(numero: number | null | undefined): string {
  return numero === null || numero === undefined ? '' : String(numero);
}

function semErros(erros: Erros, campos: string[]): Erros {
  return Object.fromEntries(Object.entries(erros).filter(([campo]) => !campos.includes(campo)));
}

// O servidor guarda só o total de gotas. Sem mexer nos dois campos, ele fica igual.
function totalGuardado({ unidade, volume, gotasPorMl }: Campos, remedio?: Remedio): string | undefined {
  const intocado = unidade === 'gota' && volume.trim() === '' && gotasPorMl.trim() === '';
  return intocado && remedio?.unidade === 'gota' ? remedio.rendimento : undefined;
}

function totalDeGotas({ volume, gotasPorMl }: Campos): string | null {
  if (erroDeQuantidade(volume) || erroDeQuantidade(gotasPorMl)) return null;
  const lido = multiplicar(volume, gotasPorMl);
  return 'total' in lido ? lido.total : null;
}

// Só com os dois campos já lidos sem erro.
function multiplicar(volume: string, gotasPorMl: string): { total: string } | { erro: string } {
  try {
    return { total: rendimentoDeGotas(lerQuantidade(volume) ?? '', lerQuantidade(gotasPorMl) ?? '') };
  } catch (erro) {
    if (!(erro instanceof RendimentoForaDoContrato)) throw erro;
    return {
      erro:
        erro.motivo === 'teto'
          ? 'O total de gotas ficou grande demais. Confira o volume e as gotas por ml.'
          : 'O total de gotas ficou com mais de três casas depois da vírgula. Confira o volume e as gotas por ml.',
    };
  }
}

export function erroDeQuantidade(texto: string, vazio = 'Preencha este campo.'): string | undefined {
  if (texto.trim() === '') return vazio;
  const lida = lerQuantidade(texto);
  if (lida === null) return motivoDeNaoLer(texto);
  return compararQuantidade(lida, '0') > 0 ? undefined : 'Escreva um número maior que zero.';
}

function errosDoRendimento(campos: Campos, remedio?: Remedio): Erros {
  if (campos.unidade === null || totalGuardado(campos, remedio)) return {};
  if (campos.unidade !== 'gota') return { rendimento: erroDeQuantidade(campos.rendimento, 'Escreva quanto vem na embalagem.') };
  const volume = erroDeQuantidade(campos.volume, 'Escreva o volume do frasco.');
  const gotasPorMl = erroDeQuantidade(campos.gotasPorMl, 'Escreva quantas gotas tem 1 ml, como está na bula.');
  if (volume || gotasPorMl) return { volume, gotasPorMl };
  const lido = multiplicar(campos.volume, campos.gotasPorMl);
  return 'erro' in lido ? { gotasPorMl: lido.erro } : {};
}

export function erroDeTexto(texto: string, maximo: number, vazio: string, longo: string): string | undefined {
  // O servidor conta caracteres inteiros, e `length` contaria um emoji como dois.
  const tamanho = [...texto.trim()].length;
  if (tamanho === 0) return vazio;
  return tamanho > maximo ? longo : undefined;
}

function erroDeInteiro(texto: string, minimo: number, maximo: number): string | undefined {
  const limpo = texto.trim();
  if (/^\d+$/.test(limpo) && Number(limpo) >= minimo && Number(limpo) <= maximo) return undefined;
  return maximo === MAXIMO_DE_DOSES ? 'Escreva um número inteiro, de 0 para cima.' : `Escreva um número inteiro de ${minimo} a ${maximo}.`;
}

// Com erro, não há dados: nada sai antes de tudo estar certo.
function ler(campos: Campos, remedio: Remedio | undefined, pedeMotivo: boolean): { erros: Erros } | { dados: DadosDoRemedio } {
  const { unidade, via } = campos;
  const prazo = prazoMostrado(campos);
  const achados: Erros = {
    nome: erroDeTexto(campos.nome, TAMANHO_DO_NOME, 'Escreva o nome do remédio.', `Encurte o nome para até ${TAMANHO_DO_NOME} caracteres.`),
    unidade: unidade ? undefined : 'Escolha a unidade.',
    via: via ? undefined : 'Escolha como o remédio é dado.',
    ...errosDoRendimento(campos, remedio),
    validade: campos.validade.trim() ? erroDeInteiro(campos.validade, 1, MAXIMO_DE_DIAS) : undefined,
    prazo: erroDeInteiro(prazo, 1, MAXIMO_DE_DIAS),
    saldoMinimo: campos.saldoMinimo.trim() ? erroDeInteiro(campos.saldoMinimo, 0, MAXIMO_DE_DOSES) : undefined,
    motivo: pedeMotivo
      ? erroDeTexto(campos.motivo, TAMANHO_DO_MOTIVO, 'Escreva o motivo da mudança.', `Encurte o motivo para até ${TAMANHO_DO_MOTIVO} caracteres.`)
      : undefined,
  };
  const erros: Erros = Object.fromEntries(Object.entries(achados).filter(([, texto]) => texto));
  if (Object.keys(erros).length > 0 || !unidade || !via) return { erros };
  return {
    dados: {
      nome: campos.nome.trim(),
      unidade,
      via,
      rendimento: rendimentoLido(campos, remedio),
      validade_aberto_dias: inteiroOuNulo(campos.validade),
      exige_receita: campos.exigeReceita,
      prazo_aviso_dias: Number(prazo.trim()),
      saldo_minimo_doses: inteiroOuNulo(campos.saldoMinimo),
    },
  };
}

// Só depois de os erros saírem vazios.
function rendimentoLido(campos: Campos, remedio?: Remedio): string {
  const lido = campos.unidade === 'gota' ? (totalGuardado(campos, remedio) ?? totalDeGotas(campos)) : lerQuantidade(campos.rendimento);
  if (lido === null) throw new Error('rendimento sem conferência');
  return lido;
}

function inteiroOuNulo(texto: string): number | null {
  return texto.trim() === '' ? null : Number(texto.trim());
}

function mesmosDados(ficha: FichaDoRemedio, dados: DadosDoRemedio): boolean {
  return (Object.keys(dados) as (keyof DadosDoRemedio)[]).every((campo) => ficha[campo] === dados[campo]);
}

const FALHA_COMUM: Falha = { titulo: 'Não salvou', frase: 'O que você preencheu continua aqui. Confira e tente de novo.' };

const NADA_MUDOU: Falha = { titulo: 'Nada mudou', frase: 'Os dados estão iguais aos da ficha. Corrija um campo antes de salvar.' };

// Salvar daqui desfaria a mudança da outra pessoa. O nome escrito vai no aviso, para copiar.
function outraPessoaMudou(nome: string): Falha {
  return {
    titulo: 'Outra pessoa mudou este remédio',
    frase: `Volte à ficha e confira os dados. Se o nome ainda não for “${nome}”, toque em Editar e corrija de novo.`,
  };
}

function falhaIncerta(novo: boolean): Falha {
  return {
    titulo: 'Não deu para saber se salvou',
    frase: `Confira a internet e salve de novo. O que você preencheu continua aqui.${novo ? ' O remédio não entra duas vezes.' : ''}`,
  };
}

// Em `entrada_invalida`, `detalhe` traz o nome do campo no contrato.
function errosDaRecusa(erro: unknown, unidade: Unidade | null): Erros {
  if (!(erro instanceof FalhaDaApi)) return {};
  if (erro.codigo === 'unidade_travada') return { unidade: UNIDADE_TRAVADA };
  if (erro.codigo !== 'entrada_invalida') return {};
  const campo = campoDoContrato(erro.detalhe, unidade);
  return campo ? { [campo]: RECUSA_DO_CAMPO } : {};
}

function campoDoContrato(detalhe: string | undefined, unidade: Unidade | null): ComErro | undefined {
  switch (detalhe) {
    case 'nome':
    case 'unidade':
    case 'via':
    case 'motivo':
      return detalhe;
    case 'rendimento':
      return unidade === 'gota' ? 'volume' : 'rendimento';
    case 'validade_aberto_dias':
      return 'validade';
    case 'prazo_aviso_dias':
      return 'prazo';
    case 'saldo_minimo_doses':
      return 'saldoMinimo';
    default:
      return undefined;
  }
}

// O envio pode terminar com a pessoa já em outra tela, e navegar ali fecharia a tela dela. Se esta
// tela só ficou atrás de outra, a volta para cá é que segue adiante.
function usarConclusao(seguir: (ficha: FichaDoRemedio) => void) {
  const emFoco = useRef(false);
  const pronta = useRef<FichaDoRemedio | null>(null);
  const seguirAtual = useRef(seguir);
  useEffect(() => {
    seguirAtual.current = seguir;
  });
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      if (pronta.current) seguirAtual.current(pronta.current);
      return () => {
        emFoco.current = false;
      };
    }, []),
  );
  return {
    concluir: (ficha: FichaDoRemedio) => {
      pronta.current = ficha;
      if (emFoco.current) seguirAtual.current(ficha);
    },
    emFoco,
  };
}

// Só cobre fechar e recarregar a aba. O voltar do navegador troca de tela sem passar por aqui.
export function usarFecharDaAba(segurar: boolean): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || !segurar) return undefined;
    const perguntar = (evento: BeforeUnloadEvent) => {
      evento.preventDefault();
      // Chrome e Edge anteriores ao 119 só perguntam com isto.
      evento.returnValue = '';
    };
    globalThis.addEventListener('beforeunload', perguntar);
    return () => globalThis.removeEventListener('beforeunload', perguntar);
  }, [segurar]);
}

// O botão de voltar do Android sairia da tela sem perguntar.
export function usarVoltarDoAndroid(segurar: boolean, sair: () => void): void {
  const aoVoltar = useRef(sair);
  useEffect(() => {
    aoVoltar.current = sair;
  });
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android' || !segurar) return undefined;
      const assinatura = BackHandler.addEventListener('hardwareBackPress', () => {
        aoVoltar.current();
        return true;
      });
      return () => assinatura.remove();
    }, [segurar]),
  );
}

// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[6] },
  grupo: { gap: tokens.espaco[4] },
  junto: { gap: tokens.espaco[2] },
  opcao: {
    minHeight: tokens.medida.alvoToque,
    justifyContent: 'center',
    paddingVertical: tokens.espaco[2],
    borderBottomWidth: 1,
  },
});
