import { useRef, useState } from 'react';
import { StyleSheet, type TextInput, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { FalhaDaApi, pedir, PRAZO_LONGO_MS, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { exportarPaciente, usarFichaDoPaciente } from '../api/consultas';
import { usarFila } from '../api/fila';
import { atualizarEu } from '../api/sessao';
import { apagarCopia, entregarArquivo } from '../arquivo/entregar';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Estado } from '../componentes/Estado';
import { Folha } from '../componentes/Folha';
import { Hora } from '../componentes/Hora';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { usarRecado } from '../componentes/Recado';
import { Tela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaEHora, diaPorExtenso, horaCurta } from '../formato/tempo';
import { tokens } from '../tema/tokens';

type Ficha = NonNullable<ReturnType<typeof usarFichaDoPaciente>['data']>;
type Editaveis = Pick<Ficha, 'nome' | 'alergias' | 'hora_resumo'>;
type Erros = Partial<Record<keyof Editaveis, string>>;
type ErrosDeApagar = { nome?: string; senha?: string; geral?: string };

const NOME_MAXIMO = 200;
const ALERGIAS_MAXIMO = 2000;
const RECUSA_DO_CAMPO = 'Confira este campo.';
const MUDOU_POR_FORA = 'Outra pessoa mudou este campo. Junte o que faltar e salve de novo.';
const CAMPOS = ['nome', 'alergias', 'hora_resumo'] as const;

// O servidor conta caracteres inteiros, e `length` contaria um emoji como dois.
const tamanho = (texto: string) => [...texto].length;

function errosDe({ nome, alergias, hora_resumo }: Editaveis): Erros {
  const erros: Erros = {};
  if (!nome) erros.nome = 'Escreva o nome.';
  else if (tamanho(nome) > NOME_MAXIMO) erros.nome = `Use até ${NOME_MAXIMO} letras.`;
  if (tamanho(alergias) > ALERGIAS_MAXIMO) erros.alergias = `Use até ${ALERGIAS_MAXIMO} letras.`;
  if (!hora_resumo) erros.hora_resumo = 'Escreva a hora.';
  return erros;
}

function juntar(ficha: Ficha, mexidos: Partial<Editaveis>): Editaveis {
  const { nome, alergias, hora_resumo } = { ...ficha, ...mexidos };
  return { nome: nome.trim(), alergias: alergias.trim(), hora_resumo };
}

function errosDaRecusa(erro: unknown): Erros {
  if (!(erro instanceof FalhaDaApi) || erro.status !== 422) return {};
  const campo = CAMPOS.find((nome) => nome === erro.detalhe);
  return campo ? { [campo]: RECUSA_DO_CAMPO } : {};
}

// O que a pessoa mexeu e outra pessoa também mudou desde que esta tela mostrou o campo.
function disputados(mexidos: Partial<Editaveis>, vistos: Partial<Editaveis>, atual: Ficha): Partial<Editaveis> {
  const deOutra: Partial<Editaveis> = {};
  for (const campo of CAMPOS) {
    if (mexidos[campo] === undefined || atual[campo] === vistos[campo] || atual[campo] === mexidos[campo]?.trim()) continue;
    deOutra[campo] = atual[campo];
  }
  return deOutra;
}

// O PUT substitui todos os campos. Por isso `salvar` relê a ficha e troca só o que a pessoa mexeu:
// salvar o nome não desfaz a alergia que outra pessoa anotou. Entre reler e gravar sobra uma janela
// curta, que só uma versão no servidor fecharia.
function usarEdicao(paciente: string, ficha: Ficha | undefined) {
  const consultas = useQueryClient();
  const recado = usarRecado();
  const [mexidos, setMexidos] = useState<Partial<Editaveis>>({});
  const [erros, setErros] = useState<Erros>({});
  // O valor do servidor quando a pessoa começou a mexer em cada campo.
  const vistos = useRef<Partial<Editaveis>>({});
  // O valor da outra pessoa fica na tela até salvar, para quem está juntando os textos.
  const [deOutra, setDeOutra] = useState<Partial<Editaveis>>({});
  const [falha, setFalha] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const emCurso = useRef(false);
  const refs = {
    nome: useRef<TextInput>(null),
    alergias: useRef<TextInput>(null),
    hora_resumo: useRef<TextInput>(null),
  };

  function mostrarErros(novos: Erros) {
    setErros(novos);
    const primeiro = CAMPOS.find((campo) => novos[campo]);
    if (primeiro) refs[primeiro].current?.focus();
  }

  function alterar(campo: keyof Editaveis, valor: string) {
    if (ficha && mexidos[campo] === undefined) vistos.current[campo] = ficha[campo];
    setMexidos((atuais) => ({ ...atuais, [campo]: valor }));
    setErros((atuais) => ({ ...atuais, [campo]: undefined }));
  }

  async function salvar() {
    if (!ficha || emCurso.current) return;
    const novos = errosDe(juntar(ficha, mexidos));
    setFalha(null);
    mostrarErros(novos);
    if (Object.keys(novos).length > 0) return;
    emCurso.current = true;
    setSalvando(true);
    let enviou = false;
    try {
      const rota = `/api/pacientes/${paciente}`;
      const atual = await pedir<Ficha>('GET', rota);
      consultas.setQueryData([paciente, 'ficha'], atual);
      const disputa = disputados(mexidos, vistos.current, atual);
      const emDisputa = CAMPOS.filter((campo) => disputa[campo] !== undefined);
      if (emDisputa.length > 0) {
        Object.assign(vistos.current, disputa);
        setDeOutra((atuais) => ({ ...atuais, ...disputa }));
        mostrarErros(Object.fromEntries(emDisputa.map((campo) => [campo, MUDOU_POR_FORA])));
        return;
      }
      enviou = true;
      const { nascimento, fuso } = atual;
      const gravada = await pedir<Ficha>('PUT', rota, { ...juntar(atual, mexidos), nascimento, fuso });
      consultas.setQueryData([paciente, 'ficha'], gravada);
      // Só o que foi enviado. Campo mexido durante o envio continua comparado com o que a pessoa viu.
      for (const campo of CAMPOS) if (mexidos[campo] !== undefined) vistos.current[campo] = gravada[campo];
      setDeOutra({});
      // O que a pessoa escreveu durante o envio continua na tela, à espera de outro Salvar.
      setMexidos((atuais) => (atuais === mexidos ? {} : atuais));
      recado('Dados salvos');
      // O nome também mora na sessão. Se esta leitura falhar, a próxima corrige.
      void consultas.invalidateQueries({ queryKey: ['eu'] });
      atualizarEu().catch(() => undefined);
    } catch (erro) {
      setFalha(enviou && deixaDuvida(erro) ? 'Não deu para confirmar se salvou' : 'Não salvou');
      mostrarErros(errosDaRecusa(erro));
    } finally {
      emCurso.current = false;
      setSalvando(false);
    }
  }

  return { mexidos, erros, deOutra, falha, salvando, refs, alterar, salvar };
}

export function DadosDoPaciente() {
  const router = useRouter();
  const { id, papel } = usarPaciente();
  const consulta = usarFichaDoPaciente(id);
  const edicao = usarEdicao(id, consulta.data);
  const edita = papel === 'responsavel';
  return (
    <Tela
      titulo="Dados da pessoa cuidada"
      volta={{ rotulo: 'Equipe', aoTocar: () => router.dismissTo('/equipe') }}
      formulario
      acao={
        edita && consulta.data ? (
          <Botao
            tipo="cheio"
            rotulo="Salvar"
            ocupado={edicao.salvando}
            aoTocar={() => void edicao.salvar()}
            testID="paciente-dados-acao"
          />
        ) : undefined
      }
    >
      <Estado consulta={consulta} vazio={{ quando: () => false, titulo: '', frase: '' }}>
        {(ficha) =>
          edita ? (
            <View style={estilo.pilha}>
              <Formulario ficha={ficha} edicao={edicao} />
              <Exportar paciente={id} fuso={ficha.fuso} />
              <Apagar paciente={id} nome={ficha.nome} />
            </View>
          ) : (
            <Leitura ficha={ficha} />
          )
        }
      </Estado>
    </Tela>
  );
}

function Formulario({ ficha, edicao }: { ficha: Ficha; edicao: ReturnType<typeof usarEdicao> }) {
  const { mexidos, erros, deOutra, falha, refs, alterar } = edicao;
  return (
    <View style={estilo.pilha}>
      <Campo
        ref={refs.nome}
        rotulo="Nome"
        valor={mexidos.nome ?? ficha.nome}
        aoAlterar={(valor) => alterar('nome', valor)}
        erro={erros.nome}
        testID="paciente-dados-nome"
      />
      <ValorDeOutra valor={deOutra.nome} />
      <Campo
        ref={refs.alergias}
        rotulo="Alergias"
        valor={mexidos.alergias ?? ficha.alergias}
        aoAlterar={(valor) => alterar('alergias', valor)}
        linhas={3}
        apoio="Deixe vazio se não houver nenhuma."
        erro={erros.alergias}
        testID="paciente-dados-alergias"
      />
      <ValorDeOutra valor={deOutra.alergias} />
      <Hora
        ref={refs.hora_resumo}
        rotulo="Hora do resumo do dia"
        hora={mexidos.hora_resumo ?? ficha.hora_resumo}
        aoAlterar={(valor) => alterar('hora_resumo', valor)}
        erro={erros.hora_resumo}
      />
      <ValorDeOutra valor={deOutra.hora_resumo} />
      <RegiaoViva urgente>
        {falha ? (
          <Aviso tipo="atraso" titulo={falha}>
            O que você escreveu continua aqui. Tente de novo.
          </Aviso>
        ) : null}
      </RegiaoViva>
    </View>
  );
}

function ValorDeOutra({ valor }: { valor: string | undefined }) {
  if (valor === undefined) return null;
  return (
    <Aviso tipo="marca" titulo="O que a outra pessoa salvou">
      {valor.trim() || 'Deixou vazio'}
    </Aviso>
  );
}

function Leitura({ ficha }: { ficha: Ficha }) {
  const linhas = [
    { rotulo: 'Nome', valor: ficha.nome, testID: 'paciente-dados-nome' },
    { rotulo: 'Alergias', valor: ficha.alergias.trim() || 'Nenhuma anotada', testID: 'paciente-dados-alergias' },
    ...(ficha.nascimento ? [{ rotulo: 'Nascimento', valor: diaPorExtenso(ficha.nascimento), testID: undefined }] : []),
    { rotulo: 'Hora do resumo do dia', valor: horaCurta(ficha.hora_resumo), testID: undefined },
  ];
  return (
    <View style={estilo.pilha}>
      {linhas.map(({ rotulo, valor, testID }) => (
        <View key={rotulo} testID={testID}>
          <Texto papel="menor" cor="texto-2">
            {rotulo}
          </Texto>
          <Texto papel="base" forte>
            {valor}
          </Texto>
        </View>
      ))}
      <Texto papel="menor" cor="texto-2">
        Só responsável altera estes dados.
      </Texto>
    </View>
  );
}

function Exportar({ paciente, fuso }: { paciente: string; fuso: string }) {
  const [ocupado, setOcupado] = useState(false);
  const [falhou, setFalhou] = useState(false);
  async function exportar() {
    setOcupado(true);
    setFalhou(false);
    try {
      const dados = await exportarPaciente(paciente);
      await entregarArquivo(`lilica-${diaEHora(dados.gerado_em, fuso).dia}.json`, JSON.stringify(dados, null, 2));
    } catch {
      setFalhou(true);
    } finally {
      setOcupado(false);
    }
  }
  return (
    <View style={estilo.secao}>
      <Texto papel="titulo">Exportar</Texto>
      <Texto papel="base">
        Um arquivo com todos os registros, remédios e doses. Ele tem dados de saúde: guarde em lugar seguro.
      </Texto>
      <Botao
        tipo="contorno"
        rotulo="Exportar os dados"
        ocupado={ocupado}
        aoTocar={() => void exportar()}
        testID="paciente-dados-exportar"
      />
      <RegiaoViva urgente>
        {falhou ? (
          <Aviso tipo="atraso" titulo="Não exportou">
            Confira a internet e tente de novo.
          </Aviso>
        ) : null}
      </RegiaoViva>
    </View>
  );
}

function Apagar({ paciente, nome }: { paciente: string; nome: string }) {
  const [aberta, setAberta] = useState(false);
  const apagar = usarApagar(paciente, () => setAberta(false));
  return (
    <View style={estilo.secao}>
      <Texto papel="titulo">Apagar</Texto>
      <Texto papel="base">Apaga os dados desta pessoa para toda a equipe. As contas de quem cuida continuam.</Texto>
      <Botao
        tipo="contorno"
        cor="vermelha"
        rotulo="Apagar todos os dados"
        aoTocar={() => setAberta(true)}
        testID="paciente-dados-apagar"
      />
      <Folha aberta={aberta} titulo={apagar.feito ? 'Dados apagados' : 'Apagar todos os dados?'} aoFechar={apagar.fechar}>
        {/* A senha mora só aqui dentro: fechar a folha desmonta e esquece. */}
        {aberta && !apagar.feito ? <PedirParaApagar nome={nome} apagar={apagar} /> : null}
        {apagar.feito ? (
          <View style={estilo.pilha}>
            <RegiaoViva>
              <Texto papel="base">Os dados foram apagados.</Texto>
            </RegiaoViva>
            <Botao tipo="cheio" rotulo="Concluir" aoTocar={apagar.fechar} />
          </View>
        ) : null}
      </Folha>
    </View>
  );
}

function errosDeApagar(erro: unknown): ErrosDeApagar {
  if (!(erro instanceof FalhaDaApi) || deixaDuvida(erro)) {
    return { geral: 'Não deu para confirmar se apagou. Confira em Hoje antes de tentar de novo.' };
  }
  const senhaRecusada = erro.codigo === 'credencial_invalida' || (erro.status === 422 && erro.detalhe === 'senha');
  if (senhaRecusada) return { senha: 'A senha não confere. Nada foi apagado.' };
  if (erro.status === 422 && erro.detalhe === 'nome') return { nome: 'O nome não confere com o cadastro. Nada foi apagado.' };
  if (erro.status === 429) return { geral: 'Muitas tentativas. Espere alguns minutos. Nada foi apagado.' };
  return { geral: 'Não deu certo. Confira em Hoje se você ainda está na equipe.' };
}

function usarApagar(paciente: string, fecharFolha: () => void) {
  const router = useRouter();
  const consultas = useQueryClient();
  const { pendentes, descartar } = usarFila();
  const [ocupado, setOcupado] = useState(false);
  const [feito, setFeito] = useState(false);
  const [erros, setErros] = useState<ErrosDeApagar>({});
  const emCurso = useRef(false);

  async function enviar(nome: string, senha: string) {
    if (emCurso.current) return;
    emCurso.current = true;
    setOcupado(true);
    setErros({});
    try {
      await pedir('POST', `/api/pacientes/${paciente}/apagar`, { senha, nome }, PRAZO_LONGO_MS);
      // O que ainda não foi enviado também é dado desta pessoa.
      for (const { id, rota } of pendentes) if (rota.startsWith(`/api/pacientes/${paciente}/`)) descartar(id);
      setFeito(true);
    } catch (erro) {
      const novos = errosDeApagar(erro);
      setErros(novos);
      // Outra pessoa pode ter mudado o nome: a dica precisa mostrar o atual.
      if (novos.nome) void consultas.invalidateQueries({ queryKey: [paciente, 'ficha'] });
    } finally {
      emCurso.current = false;
      setOcupado(false);
    }
  }

  function fechar() {
    if (emCurso.current) return;
    setErros({});
    fecharFolha();
    if (!feito) return;
    // A cópia exportada também é dado desta pessoa. Só aqui, para não cortar um envio em curso.
    try {
      apagarCopia();
    } catch {
      // A partida do app tenta de novo.
    }
    router.dismissTo('/');
    consultas.removeQueries({ queryKey: [paciente] });
    void consultas.invalidateQueries({ queryKey: ['eu'] });
    atualizarEu().catch(() => undefined);
  }

  return { ocupado, feito, erros, setErros, enviar, fechar };
}

function PedirParaApagar({ nome, apagar }: { nome: string; apagar: ReturnType<typeof usarApagar> }) {
  const [digitado, setDigitado] = useState('');
  const [senha, setSenha] = useState('');
  const campoNome = useRef<TextInput>(null);
  const campoSenha = useRef<TextInput>(null);
  const { ocupado, erros, setErros, enviar, fechar } = apagar;

  function confirmar() {
    const novos: ErrosDeApagar = {};
    if (digitado.trim() !== nome.trim()) novos.nome = `Escreva igual ao cadastro: ${nome.trim()}`;
    if (!senha) novos.senha = 'Digite a sua senha.';
    if (novos.nome || novos.senha) {
      setErros(novos);
      (novos.nome ? campoNome : campoSenha).current?.focus();
      return;
    }
    void enviar(digitado.trim(), senha);
  }

  return (
    <View style={estilo.pilha}>
      <Texto papel="base">
        Isto não tem volta: remédios, doses e registros somem para toda a equipe. O backup ainda guarda os dados por até
        30 dias. Se quiser uma cópia, exporte antes.
      </Texto>
      <Campo
        ref={campoNome}
        rotulo="Nome da pessoa cuidada"
        valor={digitado}
        aoAlterar={setDigitado}
        apoio={`Escreva: ${nome.trim()}`}
        erro={erros.nome}
      />
      <Campo ref={campoSenha} rotulo="Sua senha" senha valor={senha} aoAlterar={setSenha} erro={erros.senha} />
      <RegiaoViva urgente>{erros.geral ? <Aviso tipo="atraso" titulo={erros.geral} /> : null}</RegiaoViva>
      <Botao tipo="cheio" rotulo="Cancelar" desabilitado={ocupado} aoTocar={fechar} />
      <Botao tipo="contorno" cor="vermelha" rotulo="Apagar para sempre" ocupado={ocupado} aoTocar={confirmar} />
    </View>
  );
}

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[4] },
  secao: { gap: tokens.espaco[3], marginTop: tokens.espaco[8] },
});
