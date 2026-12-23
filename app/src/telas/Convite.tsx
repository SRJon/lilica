import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FalhaDaApi, SemRede, pedir } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { abrir, usarSessao, type SessaoAberta } from '../api/sessao';
import { ContaSemResposta } from '../componentes/AberturaSemResposta';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Caixa } from '../componentes/Caixa';
import { ErroDeCampo } from '../componentes/ErroDeCampo';
import { Folha } from '../componentes/Folha';
import { MolduraDeAcesso } from '../componentes/MolduraDeAcesso';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { usarRecado } from '../componentes/Recado';
import { Texto } from '../componentes/Texto';
import { lerTelefone } from '../formato/telefone';
import { tokens } from '../tema/tokens';
import { AvisoDaSaidaQueFalhou, AvisoDosNaoEnviados, usarSaida } from './saida';
import { TextoDoTermo } from './Termo';

type Tipo = 'entrada' | 'redefinicao';
// `incerto` é da tela: o código foi gasto, provavelmente pelo envio que ficou sem resposta.
type Situacao = { tipo: Tipo | null; situacao: 'valido' | 'vencido' | 'usado' | 'inexistente' | 'incerto' };
type Consulta = { estado: 'carregando' } | { estado: 'falha' } | { estado: 'pronta'; situacao: Situacao };
type Acao = { rotulo: string; aoTocar: () => void };
type AvisoDeErro = { titulo: string; frase: string; acao?: Acao };
type Campos = { nome: string; telefone: string; senha: string; aceito: boolean };
type Refs = Record<'nome' | 'telefone' | 'senha', RefObject<TextInput | null>>;
type Erros = { nome?: string; telefone?: string; senha?: string; termo?: string };

const CAMPOS_VAZIOS: Campos = { nome: '', telefone: '', senha: '', aceito: false };
const MENSAGEM_TELEFONE = 'Digite o telefone com DDD, como (11) 90000-0001.';
const MENSAGEM_TERMO = 'Aceite o termo para criar a conta.';
const MENSAGEM_SENHA = 'Use de 8 a 200 caracteres na senha.';

// O código só existe em memória: nunca vai para query, log, armazenamento ou queryKey.
// O roteador entrega o fragmento da URL no parâmetro '#', na web e no Android, com a query
// colada no fim. Rede social acrescenta parâmetro ao link, e ele não faz parte do código.
function lerCodigo(fragmento: string | string[] | undefined): string | undefined {
  if (typeof fragmento !== 'string') return undefined;
  try {
    return decodeURIComponent(fragmento.replace(/^#/, '').replace(/[?&].*$/, '')) || undefined;
  } catch {
    return undefined;
  }
}

function consultarConvite(codigo: string): Promise<Situacao> {
  return pedir<Situacao>('POST', '/api/convites/consultar', { codigo });
}

function validarEntrada(campos: Campos): Erros {
  const erros: Erros = {};
  const nome = campos.nome.trim();
  if (nome.length === 0) erros.nome = 'Digite seu nome.';
  else if (nome.length > 200) erros.nome = 'Use até 200 caracteres no nome.';
  if (lerTelefone(campos.telefone) === null) erros.telefone = MENSAGEM_TELEFONE;
  if (campos.senha.length < 8 || campos.senha.length > 200) erros.senha = MENSAGEM_SENHA;
  if (!campos.aceito) erros.termo = MENSAGEM_TERMO;
  return erros;
}

function validarSenha(senha: string): Erros {
  return senha.length < 8 || senha.length > 200 ? { senha: MENSAGEM_SENHA } : {};
}

function avisoDe(erro: unknown, tipo: Tipo, irParaEntrar: () => void): AvisoDeErro {
  if (erro instanceof SemRede) {
    return { titulo: 'Sem conexão', frase: 'Confira o Wi-Fi ou os dados do celular e tente de novo. O que você digitou continua aqui.' };
  }
  if (erro instanceof FalhaDaApi) {
    if (erro.status === 409) {
      return {
        titulo: 'Este telefone já tem conta',
        frase: 'O convite só cria conta nova. Entre com a sua senha, ou peça ao responsável para reativar o seu acesso.',
        acao: { rotulo: 'Ir para Entrar', aoTocar: irParaEntrar },
      };
    }
    if (erro.status === 429) return { titulo: 'Muitas tentativas', frase: 'Espere 15 minutos e tente de novo.' };
    if (erro.status === 422) return { titulo: 'Confira os dados', frase: 'Revise o nome, o telefone e a senha e tente de novo.' };
  }
  return tipo === 'entrada'
    ? { titulo: 'Não deu para criar a conta agora', frase: 'Tente de novo em instantes.' }
    : { titulo: 'Não deu para salvar a senha agora', frase: 'Tente de novo em instantes.' };
}

function tituloDaTela(consulta: Consulta): string {
  if (consulta.estado !== 'pronta') return 'Convite para a equipe';
  const { tipo, situacao } = consulta.situacao;
  const redefinicao = tipo === 'redefinicao';
  if (situacao === 'valido') return redefinicao ? 'Criar nova senha' : 'Convite para a equipe';
  if (situacao === 'incerto') return redefinicao ? 'Sua senha pode já ter mudado' : 'Sua conta pode já existir';
  return redefinicao ? 'Este link não vale mais' : 'Este convite não vale mais';
}

function fraseDoVencido({ tipo, situacao }: Situacao): string {
  const redefinicao = tipo === 'redefinicao';
  if (situacao === 'incerto') {
    return redefinicao
      ? 'Um envio ficou sem resposta. Tente entrar com a senha nova. Se não der certo, peça outro link ao responsável.'
      : 'Um envio ficou sem resposta. Tente entrar com o telefone e a senha que você criou. Se não der certo, peça outro convite.';
  }
  return redefinicao
    ? 'O link de nova senha vale 48 horas e um só uso. Peça outro ao responsável.'
    : 'Cada convite vale 48 horas e um só uso. Peça outro a quem convidou você.';
}

export function Convite() {
  const roteador = useRouter();
  const fragmento = useLocalSearchParams<{ '#'?: string }>()['#'];
  // Guardado em estado, porque o parâmetro é esvaziado logo depois.
  const [convite, setConvite] = useState(() => ({ codigo: lerCodigo(fragmento), vez: 0 }));
  const visto = useRef(fragmento);

  // Só mexer em window.location não basta: o roteador reescreve a URL a partir deste parâmetro.
  // O temporizador espera ele ligar a escuta do próprio estado, na primeira abertura.
  useEffect(() => {
    const novo = fragmento === visto.current ? undefined : lerCodigo(fragmento);
    visto.current = fragmento;
    if (novo) setConvite(({ vez }) => ({ codigo: novo, vez: vez + 1 }));
    if (!fragmento) return;
    const espera = setTimeout(() => roteador.setParams({ '#': '' }), 0);
    return () => clearTimeout(espera);
  }, [fragmento]);

  if (!convite.codigo) {
    return (
      <MolduraDeAcesso titulo="Convite para a equipe">
        <Texto papel="base" cor="texto-2">
          Abra o link que você recebeu.
        </Texto>
      </MolduraDeAcesso>
    );
  }
  // Cada link aberto é outra tela: o que sobrou do anterior, como um envio em curso, não a alcança.
  return <ConviteAberto key={convite.vez} codigo={convite.codigo} />;
}

function ConviteAberto({ codigo }: { codigo: string }) {
  const roteador = useRouter();
  const sessao = usarSessao();
  const mostra = usarRecado();
  const [tentativa, setTentativa] = useState(0);
  const [consulta, setConsulta] = useState<Consulta>({ estado: 'carregando' });
  const [campos, setCampos] = useState<Campos>(CAMPOS_VAZIOS);
  const [erros, setErros] = useState<Erros>({});
  const [aviso, setAviso] = useState<AvisoDeErro>();
  const [enviando, setEnviando] = useState(false);
  const [termoAberto, setTermoAberto] = useState(false);
  const [contaCriada, setContaCriada] = useState(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  // A conta pode valer e a sessão abrir depois. A tela segue o estado, como em Entrar.
  const aguardando = useRef(false);
  const montado = useRef(true);
  // Um envio ficou sem resposta: o servidor pode ter feito o pedido mesmo assim.
  const semResposta = useRef(false);
  const idErroTermo = useId();
  const refs: Refs = { nome: useRef(null), telefone: useRef(null), senha: useRef(null) };

  const irParaEntrar = () => roteador.replace('/entrar');
  const lendoConta = sessao.estado === 'carregando' && !contaCriada;

  useEffect(() => {
    if (aguardando.current && (sessao.estado === 'dentro' || sessao.estado === 'termo')) {
      aguardando.current = false;
      roteador.replace('/');
    }
  }, [sessao.estado, roteador]);

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  useEffect(() => {
    let vivo = true;
    setConsulta({ estado: 'carregando' });
    void consultarConvite(codigo).then(
      (situacao) => vivo && setConsulta({ estado: 'pronta', situacao }),
      () => vivo && setConsulta({ estado: 'falha' }),
    );
    return () => {
      vivo = false;
    };
  }, [codigo, tentativa]);

  function alterar(parcial: Partial<Campos>): void {
    setCampos((atuais) => ({ ...atuais, ...parcial }));
  }

  async function criarConta(): Promise<void> {
    const telefone = lerTelefone(campos.telefone);
    const nova = await pedir<SessaoAberta>('POST', '/api/convites/usar', {
      codigo,
      nome: campos.nome.trim(),
      telefone,
      senha: campos.senha,
      aceito_termo: true,
    });
    // A conta já existe: a sessão abre, ou a tela segue o estado. Nunca se envia o convite de novo.
    // Marcada antes de abrir: a conta que abre agora não é a de outra pessoa.
    setContaCriada(true);
    try {
      await abrir(nova);
      if (montado.current) roteador.replace('/');
    } catch {
      aguardando.current = true;
      alterar({ senha: '' });
      setAviso({
        titulo: 'Sua conta foi criada',
        frase: 'Não deu para abrir agora. Entre com o seu telefone e a senha que você criou.',
        acao: { rotulo: 'Ir para Entrar', aoTocar: irParaEntrar },
      });
    }
  }

  async function trocarSenha(): Promise<void> {
    await pedir<void>('POST', '/api/convites/usar', { codigo, senha: campos.senha });
    if (!montado.current) return;
    alterar({ senha: '' });
    mostra('Senha salva. Entre com ela.');
    roteador.replace('/entrar');
  }

  async function enviar(tipo: Tipo): Promise<void> {
    if (travado.current) return;
    if (contaCriada) return irParaEntrar();
    const proximos = tipo === 'entrada' ? validarEntrada(campos) : validarSenha(campos.senha);
    setErros(proximos);
    setAviso(undefined);
    if (Object.keys(proximos).length > 0) {
      // Foco no primeiro campo errado: ele pode estar fora da vista.
      const primeiro = (['nome', 'telefone', 'senha'] as const).find((campo) => proximos[campo]);
      if (primeiro) refs[primeiro].current?.focus();
      return;
    }

    travado.current = true;
    setEnviando(true);
    try {
      if (tipo === 'entrada') await criarConta();
      else await trocarSenha();
    } catch (erro) {
      if (erro instanceof FalhaDaApi && erro.status === 410) {
        setConsulta({ estado: 'pronta', situacao: { tipo, situacao: semResposta.current ? 'incerto' : 'usado' } });
      } else {
        if (deixaDuvida(erro)) semResposta.current = true;
        setAviso(avisoDe(erro, tipo, irParaEntrar));
      }
    } finally {
      travado.current = false;
      setEnviando(false);
    }
  }

  return (
    <MolduraDeAcesso titulo={tituloDaTela(consulta)}>
      {consulta.estado === 'carregando' || (lendoConta && !sessao.motivo) ? (
        <Texto papel="base" cor="texto-2">
          Conferindo o convite…
        </Texto>
      ) : consulta.estado === 'falha' ? (
        <AvisoDoConvite
          aviso={{
            titulo: 'Não deu para conferir o convite',
            frase: 'Confira a internet e tente de novo.',
            acao: { rotulo: 'Tentar de novo', aoTocar: () => setTentativa((t) => t + 1) },
          }}
        />
      ) : consulta.situacao.situacao !== 'valido' ? (
        <Vencido situacao={consulta.situacao} aoIrParaEntrar={irParaEntrar} />
      ) : lendoConta ? (
        <ContaSemResposta sessao={sessao} />
      ) : sessao.eu && !contaCriada ? (
        <ContaAberta nome={sessao.eu.usuario.nome} aoContinuar={() => roteador.replace('/')} />
      ) : consulta.situacao.tipo === 'redefinicao' ? (
        <Redefinicao
          senha={campos.senha}
          alterar={alterar}
          erro={erros.senha}
          refSenha={refs.senha}
          aviso={aviso}
          enviando={enviando}
          aoEnviar={() => void enviar('redefinicao')}
        />
      ) : (
        <Entrada
          campos={campos}
          alterar={alterar}
          erros={erros}
          refs={refs}
          idErroTermo={idErroTermo}
          aviso={aviso}
          enviando={enviando}
          aoEnviar={() => void enviar('entrada')}
          aoLerTermo={() => setTermoAberto(true)}
        />
      )}
      <Folha aberta={termoAberto} titulo="Termo de uso dos dados" aoFechar={() => setTermoAberto(false)}>
        <TextoDoTermo />
      </Folha>
    </MolduraDeAcesso>
  );
}

function AvisoDoConvite({ aviso }: { aviso?: AvisoDeErro }) {
  return (
    <RegiaoViva urgente>
      {aviso ? (
        <View style={estilo.aviso}>
          <Aviso
            tipo="atraso"
            titulo={aviso.titulo}
            acao={aviso.acao}
          >
            {aviso.frase}
          </Aviso>
        </View>
      ) : null}
    </RegiaoViva>
  );
}

// O convite abre a conta de outra pessoa. Sem sair antes, os registros de uma sairiam com o nome da outra.
function ContaAberta({ nome, aoContinuar }: { nome: string; aoContinuar: () => void }) {
  const { saindo, falhou, sairDaConta } = usarSaida();
  return (
    <View testID="convite-conta-aberta" style={estilo.campos}>
      <Texto papel="titulo" forte>{`A conta de ${nome} está aberta`}</Texto>
      <Texto papel="base">Para usar este link, saia dela antes. O link continua valendo.</Texto>
      <AvisoDosNaoEnviados />
      {falhou ? <AvisoDaSaidaQueFalhou /> : null}
      <Botao tipo="cheio" rotulo="Continuar na conta" desabilitado={saindo} aoTocar={aoContinuar} />
      <Botao tipo="contorno" rotulo="Sair desta conta" ocupado={saindo} aoTocar={() => void sairDaConta()} />
    </View>
  );
}

function Vencido({ situacao, aoIrParaEntrar }: { situacao: Situacao; aoIrParaEntrar: () => void }) {
  return (
    <View testID="convite-vencido" style={estilo.campos}>
      <Texto papel="base">{fraseDoVencido(situacao)}</Texto>
      <Botao tipo="cheio" rotulo="Ir para Entrar" aoTocar={aoIrParaEntrar} />
    </View>
  );
}

interface EntradaProps {
  campos: Campos;
  alterar: (parcial: Partial<Campos>) => void;
  erros: Erros;
  refs: Refs;
  idErroTermo: string;
  aviso?: AvisoDeErro;
  enviando: boolean;
  aoEnviar: () => void;
  aoLerTermo: () => void;
}

function Entrada({ campos, alterar, erros, refs, idErroTermo, aviso, enviando, aoEnviar, aoLerTermo }: EntradaProps) {
  return (
    <View style={estilo.formulario}>
      <View style={estilo.campos}>
        <Campo
          ref={refs.nome}
          rotulo="Seu nome"
          valor={campos.nome}
          aoAlterar={(nome) => alterar({ nome })}
          erro={erros.nome}
          apoio="Ele aparece em cada registro que você fizer."
          testID="convite-nome"
        />
        <Campo
          ref={refs.telefone}
          rotulo="Telefone com DDD"
          tipo="telefone"
          valor={campos.telefone}
          aoAlterar={(telefone) => alterar({ telefone })}
          erro={erros.telefone}
          testID="convite-telefone"
        />
        <Campo
          ref={refs.senha}
          rotulo="Crie uma senha"
          senhaNova
          valor={campos.senha}
          aoAlterar={(senha) => alterar({ senha })}
          erro={erros.senha}
          apoio="Use 8 caracteres ou mais."
          aoEnviar={aoEnviar}
          testID="convite-senha"
        />
        <View style={estilo.campo}>
          <Caixa rotulo="Li e aceito o termo de uso dos dados" marcada={campos.aceito} aoAlterar={(aceito) => alterar({ aceito })} />
          <ErroDeCampo id={idErroTermo} texto={erros.termo} />
          <Botao tipo="texto" rotulo="Ler o termo" aoTocar={aoLerTermo} />
        </View>
      </View>
      {/* Junto do botão: no celular, quem tocou nele não vê o topo do formulário. */}
      <View>
        <AvisoDoConvite aviso={aviso} />
        <Botao tipo="cheio" rotulo="Criar conta" aoTocar={aoEnviar} ocupado={enviando} testID="convite-acao" />
      </View>
    </View>
  );
}

interface RedefinicaoProps {
  senha: string;
  alterar: (parcial: Partial<Campos>) => void;
  erro?: string;
  refSenha: RefObject<TextInput | null>;
  aviso?: AvisoDeErro;
  enviando: boolean;
  aoEnviar: () => void;
}

function Redefinicao({ senha, alterar, erro, refSenha, aviso, enviando, aoEnviar }: RedefinicaoProps) {
  return (
    <View style={estilo.formulario}>
      <View style={estilo.campos}>
        <Campo
          ref={refSenha}
          rotulo="Nova senha"
          senhaNova
          valor={senha}
          aoAlterar={(valor) => alterar({ senha: valor })}
          erro={erro}
          apoio="Use 8 caracteres ou mais."
          aoEnviar={aoEnviar}
          testID="convite-senha"
        />
      </View>
      {/* Junto do botão: no celular, quem tocou nele não vê o topo do formulário. */}
      <View>
        <AvisoDoConvite aviso={aviso} />
        <Botao tipo="cheio" rotulo="Salvar senha" aoTocar={aoEnviar} ocupado={enviando} testID="convite-acao" />
      </View>
    </View>
  );
}

const estilo = StyleSheet.create({
  formulario: {
    gap: tokens.espaco[6],
  },
  aviso: {
    marginBottom: tokens.espaco[6],
  },
  campos: {
    gap: tokens.espaco[6],
  },
  campo: {
    gap: tokens.espaco[2],
  },
});
