import { useRef, useState } from 'react';
import { Keyboard, Platform, StyleSheet, View, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, SemRede, usarPaciente } from '../api/cliente';
import { usarDoses, usarReposicoes } from '../api/consultas';
import { deixaDuvida } from '../api/duvida';
import { usarFila } from '../api/fila';
import type { components } from '../api/tipos';
import { novoId } from '../api/uuid';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Radio, type FocoDoRadio, type OpcaoRadio } from '../componentes/Radio';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaEHora, somarDias } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { usarConclusao } from './conclusao';
import { envioDaDose } from './envioDaDose';
import { DosesSemRegistro } from './FichaParada';
import { usarAgora } from './agora';
import { paradaDe } from './parada';
import { resumoDe } from './prescricao';

type DadosDaFicha = components['schemas']['FichaDoRemedio'];
type NovaParada = components['schemas']['NovaParada'];
type Motivo = 'medico' | 'acabou' | 'errado' | 'outro';
type Erros = { opcao?: string; texto?: string };
type Falha = { titulo: string; frase: string };

const TAMANHO_DO_MOTIVO = 500;
const CONSULTAS = ['doses'] as const;
const MOTIVOS: OpcaoRadio<Motivo>[] = [
  { valor: 'medico', rotulo: 'O médico mandou parar' },
  { valor: 'acabou', rotulo: 'O tratamento acabou' },
  { valor: 'errado', rotulo: 'Foi cadastrado errado' },
  { valor: 'outro', rotulo: 'Outro motivo' },
];

const rotaDaFicha = (id: string) => `/remedios/${encodeURIComponent(id)}` as const;

export function PararRemedio({ ficha }: { ficha: DadosDaFicha }) {
  const { fuso } = usarPaciente();
  const roteador = useRouter();
  const hoje = diaEHora(new Date().toISOString(), fuso).dia;
  const voltar = () => roteador.dismissTo(rotaDaFicha(ficha.id));
  const texto = useRef<TextInput>(null);
  const grupo = useRef<FocoDoRadio>(null);
  const opcoes = useRef<View>(null);
  const outro = useRef<View>(null);
  const rolagem = useRef<RolagemDaTela>(null);
  const aviso = useRef<View>(null);
  const { opcao, escrito, erros, falha, enviando, escolher, escrever, parar } = usarParada(ficha, {
    aoFalhar: () => aviso.current && rolagem.current?.irAte(aviso.current),
    aoParar: voltar,
    // O erro nasce embaixo das opções, onde a ação fixa começa: sem rolar, ninguém o veria.
    aoRecusar: ({ texto: doTexto }) => {
      const trecho = doTexto ? outro.current : opcoes.current;
      if (Platform.OS !== 'web' && trecho) rolagem.current?.irAte(trecho);
      (doTexto ? texto : grupo).current?.focus();
      trazerInteiro(trecho);
    },
  });
  function escolherMotivo(novo: Motivo) {
    escolher(novo);
    if (novo !== 'outro') return;
    // Na web, a seta também escolhe, e levar o foco ao campo tiraria a pessoa das opções.
    requestAnimationFrame(() => (Platform.OS === 'web' ? trazerInteiro(outro.current) : texto.current?.focus()));
  }

  // A resposta de parar já traz a parada, e a tela ainda está saindo.
  if (paradaDe(ficha) && !enviando) {
    return (
      <Tela titulo="Parar de usar" apoio={ficha.nome} volta={{ rotulo: 'Ficha do remédio', aoTocar: voltar }}>
        <View testID="remedio-parar-parado" style={estilo.junto}>
          <Texto papel="titulo" forte>
            Este remédio já está parado
          </Texto>
          <Texto papel="base">Veja na ficha quem parou, quando e por quê.</Texto>
          <Botao tipo="cheio" rotulo="Ver a ficha" aoTocar={voltar} />
        </View>
      </Tela>
    );
  }
  const doses = ficha.prescricoes.filter(({ encerrada_em }) => encerrada_em === null);
  return (
    <Tela
      titulo="Parar de usar"
      apoio={ficha.nome}
      volta={{ rotulo: 'Ficha do remédio', aoTocar: voltar }}
      formulario
      rolagem={rolagem}
      acao={<Botao tipo="cheio" rotulo={`Parar ${ficha.nome}`} ocupado={enviando} aoTocar={() => void parar()} testID="remedio-parar-acao" />}
    >
      <View style={estilo.pilha} aria-busy={enviando}>
        <View testID="remedio-parar-doses" style={estilo.junto}>
          {doses.length > 0 ? (
            <View>
              <Texto papel="menor" cor="texto-2">
                Deixa de ser cobrado na hora, para toda a equipe
              </Texto>
              {doses.map((prescricao) => (
                <Texto key={prescricao.id} papel="base" forte>
                  {resumoDe(prescricao, { unidade: ficha.unidade, fuso, hoje })}
                </Texto>
              ))}
            </View>
          ) : (
            <Texto papel="base">Este remédio não tem dose em vigor.</Texto>
          )}
          <Texto papel="base">Nada é apagado. Dá para desfazer por 24 horas.</Texto>
        </View>
        <VencidasAntes ficha={ficha} />
        <CompraEmCurso remedio={ficha.id} />
        <View ref={opcoes}>
          <Radio ref={grupo} rotulo="Por que parou?" opcoes={MOTIVOS} valor={opcao} aoAlterar={escolherMotivo} colunas={1} erro={erros.opcao} />
        </View>
        {opcao === 'outro' ? (
          <View ref={outro}>
            <Campo ref={texto} rotulo="Qual motivo?" valor={escrito} aoAlterar={escrever} linhas={2} erro={erros.texto} testID="remedio-parar-motivo" />
          </View>
        ) : null}
        <View ref={aviso} {...(falha ? RECEBE_FOCO : {})}>
          <RegiaoViva urgente>
            {falha ? (
              <Aviso tipo="atraso" titulo={falha.titulo}>
                {falha.frase}
              </Aviso>
            ) : null}
          </RegiaoViva>
        </View>
      </View>
    </Tela>
  );
}

// A dose que já passou da hora some da lista com a parada. Registrar antes evita a dúvida depois.
function VencidasAntes({ ficha }: { ficha: DadosDaFicha }) {
  const { id: paciente, fuso } = usarPaciente();
  const { pendentes } = usarFila();
  const agora = usarAgora(paciente, CONSULTAS);
  const hoje = diaEHora(agora, fuso).dia;
  const dias = [usarDoses(paciente, { dia: somarDias(hoje, -1) }), usarDoses(paciente, { dia: hoje })];
  const vencidas = dias
    .flatMap(({ data }) => data?.doses ?? [])
    .filter(
      (dose) =>
        dose.remedio_id === ficha.id &&
        (dose.situacao === 'atrasada' || dose.situacao === 'conferir_antes') &&
        Date.parse(dose.prevista_para) < Date.parse(agora) &&
        !envioDaDose(pendentes, dose, paciente),
    );
  // Sem esta leitura, a falta da lista pareceria que está tudo registrado.
  if (dias.some(({ data, isError }) => !data && isError)) {
    return <Texto papel="base">Não deu para ver se há dose sem registro. Confira em Hoje antes de parar.</Texto>;
  }
  return <DosesSemRegistro doses={vencidas} titulo="Ainda sem registro" acao="Registrar antes" contexto={{ unidade: ficha.unidade, fuso, hoje }} />;
}

function CompraEmCurso({ remedio }: { remedio: string }) {
  const { id: paciente } = usarPaciente();
  const compra = usarReposicoes(paciente).data?.itens.find(({ remedio_id, situacao }) => remedio_id === remedio && situacao !== 'dispensada');
  if (!compra) return null;
  return (
    <View testID="remedio-parar-compra">
      <Aviso tipo="marca" titulo="Há uma compra em curso">
        {compra.responsavel ? `${compra.responsavel.nome} está cuidando dela. Ao parar, a compra sai de Reposição.` : 'Ao parar, a compra sai de Reposição.'}
      </Aviso>
    </View>
  );
}

interface Lugares {
  aoRecusar: (erros: Erros) => void;
  aoFalhar: () => void;
  aoParar: () => void;
}

function usarParada(ficha: DadosDaFicha, { aoRecusar, aoFalhar, aoParar }: Lugares) {
  const { id: paciente } = usarPaciente();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  // O mesmo id em toda tentativa: repetir não para duas vezes.
  const [id] = useState(novoId);
  const [opcao, setOpcao] = useState<Motivo | null>(null);
  const [escrito, setEscrito] = useState('');
  const [erros, setErros] = useState<Erros>({});
  const [falha, setFalha] = useState<Falha | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const { emFoco, concluir } = usarConclusao(aoParar);

  async function parar() {
    if (travado.current) return;
    setFalha(null);
    const lido = lerMotivo(opcao, escrito);
    if ('erros' in lido) {
      setErros(lido.erros);
      return void requestAnimationFrame(() => aoRecusar(lido.erros));
    }
    travado.current = true;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setEnviando(true);
    const corpo: NovaParada = { id, motivo: lido.motivo };
    try {
      // `pedir`, e nunca a fila: parada que chega horas depois encerraria uma dose que a equipe já deu.
      const nova = await pedir<DadosDaFicha>('POST', `/api/pacientes/${encodeURIComponent(paciente)}/remedios/${encodeURIComponent(ficha.id)}/paradas`, corpo);
      await consultas.cancelQueries({ queryKey: [paciente, 'remedios', ficha.id], exact: true });
      consultas.setQueryData([paciente, 'remedios', ficha.id], nova);
      // Repetir devolve a ficha atual: outra pessoa pode ter desfeito depois da tentativa que ficou sem resposta.
      if (paradaDe(nova)) mostraRecado(`${ficha.nome} parou de ser usado`);
      else mostraRecado(`${ficha.nome} continua em uso. Outra pessoa já desfez a parada`, 'atraso');
      concluir();
    } catch (erro) {
      travado.current = false;
      setEnviando(false);
      const nova = falhaDe(erro);
      setFalha(nova);
      if (emFoco.current) requestAnimationFrame(aoFalhar);
      // Quem já saiu não vê o erro da tela.
      else mostraRecado(`${nova.titulo}: ${ficha.nome}. Confira a ficha`, 'atraso');
    }
    // Sem resposta, o servidor pode ter gravado: a ficha confere.
    for (const nome of ['remedios', 'doses', 'reposicoes']) void consultas.invalidateQueries({ queryKey: [paciente, nome] });
  }

  return {
    opcao,
    escrito,
    erros,
    falha,
    enviando,
    parar,
    // Durante o envio nada muda: o que está na tela é o que foi enviado.
    escolher: (nova: Motivo) => {
      if (travado.current) return;
      setOpcao(nova);
      setErros({});
    },
    escrever: (novo: string) => {
      if (travado.current) return;
      setEscrito(novo);
      setErros({});
    },
  };
}

// Só existe na web, onde o elemento é o do navegador.
function trazerInteiro(trecho: View | null) {
  (trecho as unknown as { scrollIntoView?(opcoes: { block: 'end' }): void } | null)?.scrollIntoView?.({ block: 'end' });
}

function lerMotivo(opcao: Motivo | null, escrito: string): { erros: Erros } | { motivo: string } {
  if (opcao === null) return { erros: { opcao: 'Escolha o motivo.' } };
  if (opcao !== 'outro') return { motivo: MOTIVOS.find(({ valor }) => valor === opcao)?.rotulo ?? '' };
  const motivo = escrito.trim();
  if (motivo === '') return { erros: { texto: 'Escreva o motivo.' } };
  // O servidor conta caracteres inteiros, e `length` contaria um emoji como dois.
  if ([...motivo].length > TAMANHO_DO_MOTIVO) return { erros: { texto: `Encurte o motivo para até ${TAMANHO_DO_MOTIVO} caracteres.` } };
  return { motivo };
}

function falhaDe(erro: unknown): Falha {
  if (erro instanceof SemRede) {
    return { titulo: 'Sem resposta do servidor', frase: 'Parar precisa de internet, e nada fica guardado para enviar depois. Confira a internet e tente de novo. Repetir não faz mal.' };
  }
  if (deixaDuvida(erro)) return { titulo: 'Não deu para saber se parou', frase: 'Confira a ficha do remédio, ou tente de novo. Repetir não faz mal.' };
  if ((erro as FalhaDaApi).codigo === 'entrada_invalida') return { titulo: 'O servidor não aceitou o motivo', frase: 'O remédio continua em uso. Confira o motivo e tente de novo.' };
  // Servidor de antes não tem esta rota.
  return { titulo: 'Não foi possível parar agora', frase: 'O remédio continua em uso.' };
}

// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[6] },
  junto: { gap: tokens.espaco[3] },
});
