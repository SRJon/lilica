import { useEffect, useRef } from 'react';
import { PixelRatio, Platform, StyleSheet, View } from 'react-native';
import type { components } from '../api/tipos';
import { Botao } from '../componentes/Botao';
import { focarTrecho } from '../componentes/foco';
import { Icone, type NomeIcone } from '../componentes/Icone';
import { Texto } from '../componentes/Texto';
import { partesDoRegistro } from '../formato/registro';
import { comUnidade } from '../formato/quantidade';
import { diaEHora, diaEHoraPorExtenso, horaCurta } from '../formato/tempo';
import { usarLetraGrande } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { conflitoAberto, ehRepetido } from './Conflito';

export type Registro = components['schemas']['Registro'];

const LARGURA_DA_HORA = 56;
const LARGURA_DA_AUTORIA = 120;
// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : null;
const ICONE: Record<Registro['tipo'], NomeIcone> = {
  dose: 'dose',
  refeicao: 'refeicao',
  diario: 'diario',
  liquido: 'liquido',
  sinal_vital: 'sinalVital',
  higiene: 'higiene',
  evacuacao: 'evacuacao',
  sono: 'sono',
  ocorrencia: 'ocorrencia',
};
const DESFECHO = {
  mesma_dose: 'Segundo relato da mesma dose',
  dose_a_mais: 'Dose a mais',
  dose_anulada: 'A outra dose foi marcada como errada, e este relato vale',
};

export interface ItemDaLinhaProps {
  registro: Registro;
  fuso: string;
  // Quem relatou a mesma refeição. Só quando há divergência.
  autores?: string[];
  // Ausente quando a pessoa não pode anular este registro.
  aoAnular?: () => void;
  aoVerConflito: () => void;
  // Leva o foco a este item: o primeiro da página nova, ou o que acabou de ser anulado.
  comFoco?: boolean;
  // O foco vale uma vez: sem isto, o item o tomaria de novo ao trocar o filtro.
  aoFocar: () => void;
}

export function ItemDaLinha({ registro, fuso, autores = [], aoAnular, aoVerConflito, comFoco = false, aoFocar }: ItemDaLinhaProps) {
  const item = useRef<View>(null);
  useEffect(() => {
    if (!comFoco || !item.current) return;
    focarTrecho(item.current);
    aoFocar();
  }, [comFoco, aoFocar]);
  const { cores } = usarTema();
  const empilha = usarLetraGrande();
  const { anulacao } = registro;
  const hora = horaCurta(diaEHora(registro.ocorrido_em, fuso).hora);
  const cor = anulacao ? 'texto-2' : 'texto';
  const local = registro.dose?.local_aplicacao;
  return (
    <View ref={item} {...RECEBE_FOCO} testID="linha-do-tempo-item" role="listitem" style={[estilo.item, empilha ? estilo.quebra : null, { borderBottomColor: cores.linha }]}>
      <View style={{ minWidth: LARGURA_DA_HORA * PixelRatio.getFontScale() }}>
        <Texto papel="base" forte cor={cor}>
          {hora}
        </Texto>
      </View>
      <Icone nome={anulacao ? 'anulado' : (ICONE[registro.tipo] ?? 'diario')} cor="texto-2" />
      <View style={[estilo.corpo, empilha ? estilo.linhaInteira : null]}>
        <Texto papel="base" forte cor={cor} riscado={anulacao !== null}>
          {fatoDoRegistro(registro)}
        </Texto>
        {[local, registro.dose?.motivo, registro.texto].filter(Boolean).map((texto, indice) => (
          <Texto key={indice} papel="base" cor={cor} riscado={anulacao !== null}>
            {texto}
          </Texto>
        ))}
        {marcasDe(registro, autores).map((marca) => (
          <Marca key={marca}>{marca}</Marca>
        ))}
        {conflitoAberto(registro) ? (
          <Botao tipo="texto" rotulo="Ver registros" nomeAcessivel={`Ver os dois registros de ${fatoDoRegistro(registro)}`} aoTocar={aoVerConflito} />
        ) : null}
        {anulacao ? (
          <Texto papel="base">
            {`${comoFoiRiscado(registro)} ${anulacao.autor.nome} ${quando(anulacao.anulado_em, registro.ocorrido_em, fuso)}: ${anulacao.motivo}`}
          </Texto>
        ) : null}
        <View style={estilo.pe}>
          <View style={[estilo.autoria, empilha ? estilo.linhaInteira : null]}>
            <Texto papel="menor" cor="texto-2">
              {`${registro.autor.nome}, gravado ${quando(registro.gravado_em, registro.ocorrido_em, fuso)}`}
            </Texto>
          </View>
          {aoAnular ? (
            <View style={estilo.acao}>
              <Botao tipo="texto" rotulo="Marcar como errado" nomeAcessivel={`Marcar como errado: ${fatoDoRegistro(registro)}, às ${hora}`} aoTocar={aoAnular} />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function Marca({ children }: { children: string }) {
  const { cores } = usarTema();
  return (
    <View style={[estilo.marca, { backgroundColor: cores.marca }]}>
      <Texto papel="menor" cor="sobre-marca" forte>
        {children}
      </Texto>
    </View>
  );
}

// Almoço: comeu metade. Na dose dada, a quantidade entra junto.
export function fatoDoRegistro(registro: Registro): string {
  // Aplicativo antigo com servidor novo. Um tipo desconhecido não pode derrubar a lista.
  if (!(registro.tipo in ICONE)) return 'Registro que este aplicativo ainda não mostra. Atualize o aplicativo';
  const { rotulo, valor } = partesDoRegistro(registro);
  const { dose } = registro;
  return dose?.quantidade ? `${rotulo}: ${valor}, ${comUnidade(dose.quantidade, dose.unidade)}` : `${rotulo}: ${valor}`;
}

// A recusa que perde para a dose dada não é relato repetido: ela só não vale mais.
function comoFoiRiscado(registro: Registro): string {
  if (!ehRepetido(registro)) return 'Marcado como errado por';
  return registro.dose?.resultado === 'recusada' ? 'Deixou de valer por resposta de' : 'Marcado como repetido por';
}

// Só o dia diferente do fato aparece: às 8h06, ou em 23 de dezembro, às 0h10.
function quando(instante: string, fato: string, fuso: string): string {
  const { dia, hora } = diaEHora(instante, fuso);
  return dia === diaEHora(fato, fuso).dia ? `às ${horaCurta(hora)}` : `em ${diaEHoraPorExtenso(instante, fuso)}`;
}

function marcasDe({ importante, divergente, fora_do_limite, conflito, anulacao }: Registro, autores: string[]): string[] {
  // Anulado já não vale: marca pediria atenção a algo resolvido.
  if (anulacao) return [];
  return [
    importante ? 'Importante' : '',
    divergente ? ['Relatos diferentes', autores.join(' e ')].filter(Boolean).join(': ') : '',
    fora_do_limite ? 'Fora do limite da receita' : '',
    conflito ? (conflito.resolucao ? DESFECHO[conflito.resolucao] : 'Dose com dois registros') : '',
  ].filter(Boolean);
}

const estilo = StyleSheet.create({
  item: {
    flexDirection: 'row',
    gap: tokens.espaco[2],
    paddingTop: tokens.espaco[3],
    borderBottomWidth: 1,
  },
  quebra: {
    flexWrap: 'wrap',
  },
  linhaInteira: {
    flexBasis: '100%',
  },
  corpo: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-start',
    gap: tokens.espaco[1],
  },
  marca: {
    paddingHorizontal: tokens.espaco[2],
    borderRadius: tokens.raio.item,
  },
  pe: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    // O botão desce quando não cabe ao lado da autoria, como em 320 px.
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.espaco[2],
    minHeight: tokens.medida.alvoToque,
    paddingBottom: tokens.espaco[1],
  },
  // Desconta o recuo interno do botão: o rótulo alinha com o texto de cima, e cabe em 320 px.
  acao: {
    flexShrink: 1,
    marginLeft: -tokens.espaco[4],
  },
  autoria: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: LARGURA_DA_AUTORIA,
    minWidth: 0,
  },
});
