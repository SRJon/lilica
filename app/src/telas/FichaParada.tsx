import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { usarFila } from '../api/fila';
import type { components } from '../api/tipos';
import { Botao } from '../componentes/Botao';
import { Folha } from '../componentes/Folha';
import { usarRecado } from '../componentes/Recado';
import { Texto } from '../componentes/Texto';
import { diaEHora, horaCurta, somarDias } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { usarConclusao } from './conclusao';
import { envioDaDose } from './envioDaDose';
import { FolhaDeDose, type DoseParaRegistrar } from './FolhaDeDose';
import { diaEscrito, momentoEscrito, type Contexto } from './Historico';
import { conferirPorParada, dentroDoPrazo, paradaDe, quandoParou, type ParadaDaFicha } from './parada';

type DadosDaFicha = components['schemas']['FichaDoRemedio'];
type Falha = { titulo: string; frase: string; rotulo: string; seguir: 'voltar' | 'repetir' | 'confirmar' };

const rotaDeVoltar = (id: string) => `/remedios/${encodeURIComponent(id)}/prescricao?modo=voltar` as const;

// Quem parou, quando, por quê e a dose que volta. As doses já vêm escritas pela ficha.
export function BlocoDaParada({ parada, doses, contexto, agora }: { parada: ParadaDaFicha; doses: string[]; contexto: Contexto; agora: string }) {
  const noPrazo = dentroDoPrazo(parada, agora);
  return (
    <View testID="remedio-parado" style={estilo.bloco}>
      <View style={estilo.junto}>
        <Texto papel="titulo" forte>
          {`Parou de ser usado ${quandoParou(parada, contexto)}, por ${parada.autor.nome}.`}
        </Texto>
        <Texto papel="base">{`Motivo: ${parada.motivo}`}</Texto>
      </View>
      {doses.length > 0 ? (
        <View>
          <Texto papel="menor" cor="texto-2">
            {noPrazo ? 'Dose que volta se você desfizer' : 'Dose de antes'}
          </Texto>
          {doses.map((dose) => (
            <Texto key={dose} papel="base" forte>
              {dose}
            </Texto>
          ))}
        </View>
      ) : null}
      <Texto papel="base">
        {noPrazo
          ? `Dá para desfazer até ${momentoEscrito(parada.desfazer_ate, contexto)}.`
          : 'O prazo para desfazer acabou. Para voltar a usar, cadastre a dose da receita.'}
      </Texto>
    </View>
  );
}

// A folha das recusas mora aqui: o prazo pode acabar com ela aberta, e o botão muda embaixo.
export function AcaoDaParada({ ficha, parada, agora }: { ficha: DadosDaFicha; parada: ParadaDaFicha; agora: string }) {
  const roteador = useRouter();
  const { falha, aberta, enviando, enviar, fechar } = usarDesfazer(ficha, parada);
  const voltar = () => roteador.push(rotaDeVoltar(ficha.id));
  const noPrazo = dentroDoPrazo(parada, agora);

  function seguir() {
    if (falha?.seguir === 'repetir' || falha?.seguir === 'confirmar') return void enviar(falha.seguir === 'confirmar');
    fechar();
    if (falha?.seguir === 'voltar') voltar();
  }
  return (
    <View style={estilo.junto}>
      <Botao tipo={noPrazo ? 'contorno' : 'cheio'} rotulo={noPrazo ? 'Voltar com outra dose' : 'Voltar a usar'} aoTocar={voltar} testID="remedio-parado-voltar" />
      {noPrazo ? <Botao tipo="cheio" rotulo="Desfazer" ocupado={enviando} aoTocar={() => void enviar()} testID="remedio-parado-desfazer" /> : null}
      <Folha aberta={aberta} titulo={falha?.titulo ?? ''} aoFechar={fechar}>
        {falha ? (
          <View style={estilo.bloco}>
            <Texto papel="base">{falha.frase}</Texto>
            <Botao tipo="cheio" rotulo={falha.rotulo} ocupado={enviando} aoTocar={seguir} testID="remedio-parado-seguir" />
          </View>
        ) : null}
      </Folha>
    </View>
  );
}

function usarDesfazer(ficha: DadosDaFicha, parada: ParadaDaFicha) {
  const { id: paciente } = usarPaciente();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const [falha, setFalha] = useState<Falha | null>(null);
  const [aberta, setAberta] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const { emFoco } = usarConclusao(() => undefined);

  async function enviar(confirmaNome = false) {
    if (travado.current) return;
    travado.current = true;
    setEnviando(true);
    let incerto = false;
    const rota = `/api/pacientes/${encodeURIComponent(paciente)}/remedios/${encodeURIComponent(ficha.id)}`;
    try {
      const nova = await pedir<DadosDaFicha>('POST', `${rota}/paradas/${encodeURIComponent(parada.id)}/desfazer`, confirmaNome ? { confirma_nome: true } : {});
      // Uma consulta que já estava em curso traria a parada de volta.
      await consultas.cancelQueries({ queryKey: [paciente, 'remedios', ficha.id], exact: true });
      consultas.setQueryData([paciente, 'remedios', ficha.id], nova);
      // Repetir devolve a ficha atual, e outra pessoa pode ter parado de novo no meio.
      if (paradaDe(nova)) mostraRecado(`${ficha.nome} continua parado. Confira a ficha`, 'atraso');
      else mostraRecado(`${ficha.nome} voltou a ser usado, com a mesma dose`);
    } catch (erro) {
      incerto = deixaDuvida(erro);
      // A releitura tira a parada da ficha, e a folha dela sairia junto com o aviso.
      if ((erro as FalhaDaApi).codigo === 'remedio_em_uso') mostraRecado(`${ficha.nome} já voltou a ser usado, com outra dose. Confira a ficha`, 'atraso');
      else {
        setFalha(falhaDe(erro));
        setAberta(true);
        if (!emFoco.current) mostraRecado(`Não deu para confirmar se ${ficha.nome} voltou. Confira a ficha`, 'atraso');
      }
    }
    travado.current = false;
    setEnviando(false);
    // Sem resposta, o servidor pode ter gravado: a ficha confere.
    void consultas.invalidateQueries({ queryKey: [paciente, 'doses'] });
    await consultas.invalidateQueries({ queryKey: [paciente, 'remedios'] });
    const lida = consultas.getQueryData<DadosDaFicha>([paciente, 'remedios', ficha.id]);
    if (incerto && lida && !paradaDe(lida)) mostraRecado(`${ficha.nome} voltou a ser usado`);
  }
  return { falha, aberta, enviando, enviar, fechar: () => setAberta(false) };
}

function falhaDe(erro: unknown): Falha {
  if (deixaDuvida(erro)) {
    return { titulo: 'Não deu para saber se desfez', frase: 'Confira a internet e tente de novo. Repetir não faz mal.', rotulo: 'Tentar de novo', seguir: 'repetir' };
  }
  switch ((erro as FalhaDaApi).codigo) {
    case 'nome_repetido':
      return {
        titulo: 'Já existe outro remédio com este nome em uso',
        frase: 'Confira se não é o mesmo remédio. Com os dois em uso, as doses dos dois aparecem.',
        rotulo: 'Desfazer mesmo assim',
        seguir: 'confirmar',
      };
    case 'prazo_encerrado':
      return { titulo: 'O prazo para desfazer acabou', frase: 'O remédio continua parado. Para voltar a usar, cadastre a dose da receita.', rotulo: 'Voltar a usar', seguir: 'voltar' };
    default:
      return { titulo: 'Não desfez', frase: 'O remédio continua parado. Tente de novo.', rotulo: 'Tentar de novo', seguir: 'repetir' };
  }
}

// Vencidas de hoje e de ontem. Na ficha em uso, as que o desfazer trouxe de volta.
export function DosesSemRegistro({ doses, titulo, acao = 'Registrar', contexto }: { doses: DoseParaRegistrar[]; titulo: string; acao?: string; contexto: Contexto }) {
  const { id: paciente } = usarPaciente();
  const { pendentes } = usarFila();
  const { cores } = usarTema();
  const [folha, setFolha] = useState<{ dose: DoseParaRegistrar; aberta: boolean }>();
  return (
    <>
      {doses.length > 0 ? (
        <View testID="remedio-ficha-sem-registro">
          <Texto papel="titulo" forte>
            {titulo}
          </Texto>
          {doses.map((dose) => {
            const nome = nomeDaDose(dose, contexto);
            const envio = envioDaDose(pendentes, dose, paciente);
            return (
              <View key={'prevista_para' in dose ? `${dose.prescricao_id} ${dose.prevista_para}` : dose.prescricao_id} style={[estilo.dose, { borderBottomColor: cores.linha }]}>
                <View style={estilo.flexivel}>
                  <Texto papel="base" forte>
                    {nome}
                  </Texto>
                  {envio || conferirPorParada(dose) ? (
                    <Texto papel="menor" cor="texto-2">
                      {envio ? (envio.gravado ? 'Já registrada. Falta atualizar a tela' : 'Registrada neste aparelho, falta enviar') : 'O remédio estava parado neste horário.'}
                    </Texto>
                  ) : null}
                </View>
                {envio ? null : (
                  <Botao
                    rotulo={acao}
                    nomeAcessivel={`${acao}: ${nome}`}
                    aoTocar={() => setFolha({ dose, aberta: true })}
                    testID="remedio-ficha-registrar"
                  />
                )}
              </View>
            );
          })}
        </View>
      ) : null}
      {/* Fora da lista: a ficha tira a dose assim que ela é registrada, e a folha ainda está saindo. */}
      {folha ? <FolhaDeDose dose={folha.dose} aberta={folha.aberta} aoFechar={() => setFolha({ ...folha, aberta: false })} /> : null}
    </>
  );
}

function nomeDaDose(dose: DoseParaRegistrar, { fuso, hoje }: Contexto): string {
  if (!('prevista_para' in dose)) return 'Dose se necessário';
  const { dia, hora } = diaEHora(dose.prevista_para, fuso);
  // Os dias contam da parada, que pode ter semanas.
  const quando = dia === hoje ? 'hoje' : dia === somarDias(hoje, -1) ? 'ontem' : diaEscrito(dia, hoje);
  return `Dose das ${horaCurta(hora)} de ${quando}`;
}

const estilo = StyleSheet.create({
  bloco: { gap: tokens.espaco[4] },
  junto: { gap: tokens.espaco[2] },
  dose: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.espaco[3],
    paddingVertical: tokens.espaco[3],
    borderBottomWidth: 1,
  },
  flexivel: { flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0 },
});
