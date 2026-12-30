import { useEffect, useRef, useState, type Ref } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { usarPaciente } from '../api/cliente';
import { usarMovimentos } from '../api/consultas';
import type { components } from '../api/tipos';
import { Botao } from '../componentes/Botao';
import { Estado } from '../componentes/Estado';
import { focarTrecho } from '../componentes/foco';
import { Texto } from '../componentes/Texto';
import { comUnidade } from '../formato/quantidade';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { momentoEscrito, type Contexto } from './Historico';

type Movimento = components['schemas']['MovimentoDeEstoque'];

const ITENS_DE_INICIO = 5;
const TITULO: Record<Movimento['motivo'], string> = {
  entrada: 'Entrada',
  dose: 'Dose dada',
  devolucao: 'Dose marcada como errada, voltou ao estoque',
  contagem: 'Contagem',
};
// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };

export function Movimentos({ remedio, contexto }: { remedio: string; contexto: Contexto }) {
  const { id: paciente } = usarPaciente();
  const consulta = usarMovimentos(paciente, remedio);
  const [visiveis, setVisiveis] = useState(ITENS_DE_INICIO);
  const [topo, setTopo] = useState<number>();
  const primeiroNovo = useRef<View>(null);
  const total = consulta.data?.length ?? 0;
  // O botão some ou desce ao ser tocado, e o foco vai para a primeira linha nova.
  const chegou = topo !== undefined && total > topo;
  useEffect(() => {
    if (chegou && primeiroNovo.current) focarTrecho(primeiroNovo.current);
  }, [chegou, topo]);

  function verMais() {
    setTopo(Math.min(visiveis, total));
    setVisiveis(Infinity);
    if (visiveis >= total) void consulta.fetchNextPage();
  }

  return (
    <Estado
      consulta={consulta}
      vazio={{ quando: (itens) => itens.length === 0, titulo: 'Nenhum movimento', frase: 'Entrada, dose e contagem deste remédio aparecem aqui.' }}
    >
      {(itens) => (
        <View>
          <View role="list">
            {itens.slice(0, visiveis).map((movimento, indice) => (
              <Linha key={movimento.id} movimento={movimento} contexto={contexto} topo={indice === topo ? primeiroNovo : undefined} />
            ))}
          </View>
          {visiveis < itens.length || consulta.hasNextPage ? (
            <View style={estilo.mais}>
              <Botao
                rotulo="Ver mais"
                nomeAcessivel="Ver mais em Entradas e saídas"
                ocupado={consulta.isFetchingNextPage}
                aoTocar={verMais}
                testID="movimentos-ver-mais"
              />
            </View>
          ) : null}
        </View>
      )}
    </Estado>
  );
}

function Linha({ movimento, contexto, topo }: { movimento: Movimento; contexto: Contexto; topo?: Ref<View> }) {
  const { cores } = usarTema();
  const { motivo, quantidade, saldo, dose_a_mais, ocorrido_em, autor } = movimento;
  const contagem = motivo === 'contagem';
  return (
    <View role="listitem" testID="movimento" style={[estilo.linha, { borderBottomColor: cores.linha }]}>
      <View ref={topo} {...(topo ? RECEBE_FOCO : {})} style={estilo.fato}>
        <Texto papel="base" forte>
          {dose_a_mais && motivo === 'dose' ? 'Dose a mais' : TITULO[motivo]}
        </Texto>
        <Texto papel="menor" cor="texto-2">
          {`${autor.nome}, ${momentoEscrito(ocorrido_em, contexto)}`}
        </Texto>
      </View>
      <View style={estilo.valores}>
        <Texto papel="base" forte aDireita>
          {contagem ? comUnidade(quantidade, contexto.unidade) : comSinal(quantidade, contexto)}
        </Texto>
        {/* Na contagem, o valor contado já é o saldo. */}
        {contagem ? null : (
          <Texto papel="menor" cor="texto-2" aDireita>
            {`Saldo: ${saldo.startsWith('-') ? comSinal(saldo, contexto) : comUnidade(saldo, contexto.unidade)}`}
          </Texto>
        )}
      </View>
    </View>
  );
}

function comSinal(quantidade: string, { unidade }: Contexto): string {
  return quantidade.startsWith('-') ? `\u2212${comUnidade(quantidade.slice(1), unidade)}` : `+${comUnidade(quantidade, unidade)}`;
}

const estilo = StyleSheet.create({
  linha: { flexDirection: 'row', gap: tokens.espaco[3], paddingVertical: tokens.espaco[3], borderBottomWidth: 1 },
  fato: { flex: 1, minWidth: 0 },
  valores: { flexShrink: 0, maxWidth: '45%', alignItems: 'flex-end' },
  mais: { marginTop: tokens.espaco[4] },
});
