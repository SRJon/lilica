import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { components } from '../api/tipos';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Ficha, type ParFicha } from '../componentes/Ficha';
import { Texto } from '../componentes/Texto';
import { partesDoRegistro } from '../formato/registro';
import { diaEHora, horaCurta } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { Marca } from './ItemDaLinha';

type Resumo = components['schemas']['ResumoDoDia'];

interface ResumoDoDiaProps {
  resumo: Resumo;
  fuso: string;
  // No celular, abre só com o que pede atenção: a lista de registros precisa aparecer na primeira dobra.
  curto?: boolean;
}

// Copia e conta o que foi registrado. Não interpreta nada.
export function ResumoDoDia({ resumo, fuso, curto = false }: ResumoDoDiaProps) {
  const [aberto, setAberto] = useState(false);
  const completo = !curto || aberto;
  const { importantes, refeicoes, diarios, liquido_ml } = resumo;
  const doses = contagem(resumo.doses);
  const vazio = !doses && liquido_ml === 0 && [importantes, refeicoes, diarios].every((lista) => lista.length === 0);
  const sobra = liquido_ml > 0 || refeicoes.length > 0 || diarios.length > 0 || importantes.some(({ texto }) => texto);
  const divergentes = refeicoes.filter(({ divergente }) => divergente);
  return (
    <View testID="linha-do-tempo-resumo" style={estilo.resumo}>
      <Texto papel="titulo">Resumo do dia</Texto>
      {vazio ? <Texto papel="base">Nenhuma dose com horário, refeição, líquido, diário ou ocorrência importante.</Texto> : null}
      {importantes.map((registro) => {
        const { rotulo, valor } = partesDoRegistro(registro);
        const autoria = `${registro.autor.nome}, às ${horaCurta(diaEHora(registro.ocorrido_em, fuso).hora)}.`;
        return (
          <Aviso key={registro.id} tipo="marca" titulo={`${rotulo}: ${valor}`}>
            {[autoria, completo ? registro.texto : ''].filter(Boolean).join(' ')}
          </Aviso>
        );
      })}
      <Ficha
        pares={[
          { rotulo: 'Doses', valor: doses },
          ...(completo ? outros(resumo) : []),
        ]}
      />
      {divergentes.map(({ refeicao, registros }) => (
        <View key={refeicao} style={estilo.divergente}>
          <Marca>{`${partesDoRegistro(registros[0]).rotulo}: relatos diferentes, ${nomes(registros)}`}</Marca>
          {completo
            ? registros.map((registro) => (
                <Texto key={registro.id} papel="base">
                  {`${registro.autor.nome}: ${partesDoRegistro(registro).valor}`}
                </Texto>
              ))
            : null}
        </View>
      ))}
      {curto && sobra ? (
        <Botao
          tipo="texto"
          rotulo={aberto ? 'Ver menos' : 'Ver o resumo completo'}
          aoTocar={() => setAberto(!aberto)}
          testID="linha-do-tempo-completo"
        />
      ) : null}
    </View>
  );
}

function outros({ refeicoes, liquido_ml, diarios }: Resumo): ParFicha[] {
  return [
    ...refeicoes.filter(({ divergente }) => !divergente).map(({ registros }) => partesDoRegistro(registros[0])),
    { rotulo: 'Líquido', valor: liquido_ml > 0 ? `${liquido_ml} ml` : null },
    ...diarios.map((registro) => ({ rotulo: `Diário, ${registro.autor.nome}`, valor: partesDoRegistro(registro).valor })),
  ];
}

function nomes(registros: Resumo['refeicoes'][number]['registros']): string {
  return [...new Set(registros.map(({ autor }) => autor.nome))].join(' e ');
}

function contagem(doses: Resumo['doses']): string {
  const partes: [number, string, string][] = [
    [doses.previstas, 'prevista', 'previstas'],
    [doses.dadas, 'dada', 'dadas'],
    [doses.recusadas, 'recusada', 'recusadas'],
    [doses.nao_dadas, 'não dada', 'não dadas'],
    [doses.atrasadas, 'atrasada', 'atrasadas'],
    [doses.em_conflito, 'em conflito', 'em conflito'],
  ];
  return partes
    .filter(([quantas]) => quantas > 0)
    .map(([quantas, uma, varias]) => `${quantas} ${quantas === 1 ? uma : varias}`)
    .join(', ');
}

const estilo = StyleSheet.create({
  resumo: {
    gap: tokens.espaco[3],
  },
  divergente: {
    alignItems: 'flex-start',
    gap: tokens.espaco[1],
  },
});
