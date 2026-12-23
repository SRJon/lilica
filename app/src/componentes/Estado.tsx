import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { diaEHora, diaEHoraPorExtenso, horaCurta } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { Aviso } from './Aviso';
import { Botao } from './Botao';
import { RegiaoViva } from './RegiaoViva';
import { Texto } from './Texto';

// Forma do useQuery do TanStack que a tela passa. Um resultado real cabe aqui sem adaptação.
export interface ConsultaEstado<T> {
  data: T | undefined;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  errorUpdateCount: number;
  // `paused` quando o aparelho está sem internet.
  fetchStatus?: 'fetching' | 'paused' | 'idle';
  // Em milissegundos, como no TanStack.
  dataUpdatedAt?: number;
  refetch: () => unknown;
}

const DADO_ANTIGO_MS = 2 * 60_000;
// Busca rápida não mostra o aviso: ele empurraria os botões para baixo do dedo.
const BUSCA_LENTA_MS = 1000;

export interface VazioEstado<T> {
  quando: (dado: T) => boolean;
  titulo: string;
  frase: string;
  acao?: { rotulo: string; aoTocar: () => void };
}

export interface EstadoProps<T> {
  consulta: ConsultaEstado<T>;
  vazio: VazioEstado<T>;
  // Com ele, a busca lenta sobre dado antigo mostra a hora do dado.
  fuso?: string;
  children: (dado: T) => ReactNode;
}

// Carregando, erro, vazio e conteúdo. Dado já na tela nunca some por falha de atualização.
export function Estado<T>({ consulta, vazio, fuso, children }: EstadoProps<T>) {
  const { data, isError, isFetching, refetch } = consulta;
  const tentarDeNovo = () => {
    void refetch();
  };
  // Sem dado, a nova tentativa volta a consulta para `pending`. O erro fica na tela até ela
  // terminar, para o botão não sumir debaixo do foco. A conta é da consulta: outra chave começa em 0.
  const falhouAntes = data === undefined && consulta.errorUpdateCount > 0;
  const antigoDe = data !== undefined && fuso && isFetching ? consulta.dataUpdatedAt : undefined;

  return (
    <View>
      <RegiaoViva>
        <Situacao
          semDado={data === undefined}
          semInternet={consulta.fetchStatus === 'paused'}
          falhou={isError || falhouAntes}
          buscando={isFetching}
          tentarDeNovo={tentarDeNovo}
        />
        {antigoDe && fuso && !isError && consulta.fetchStatus !== 'paused' ? <Atualizando key={antigoDe} de={antigoDe} fuso={fuso} /> : null}
      </RegiaoViva>
      {data === undefined ? null : vazio.quando(data) ? (
        <View style={estilo.bloco}>
          <Texto papel="titulo">{vazio.titulo}</Texto>
          <Texto papel="base">{vazio.frase}</Texto>
          {vazio.acao ? (
            <Botao tipo="cheio" rotulo={vazio.acao.rotulo} aoTocar={vazio.acao.aoTocar} />
          ) : null}
        </View>
      ) : (
        children(data)
      )}
    </View>
  );
}

// Outra pessoa pode ter registrado enquanto o app estava fechado, e a dose dela ainda aparece como pendente.
function Atualizando({ de, fuso }: { de: number; fuso: string }) {
  const [lenta, setLenta] = useState(false);
  useEffect(() => {
    const espera = setTimeout(() => setLenta(true), BUSCA_LENTA_MS);
    return () => clearTimeout(espera);
  }, []);
  if (!lenta || Date.now() - de <= DADO_ANTIGO_MS) return null;
  return (
    <View style={estilo.situacao}>
      <Texto papel="base">{`Atualizando. Os dados abaixo são ${deQuando(de, fuso)}`}</Texto>
    </View>
  );
}

function deQuando(instante: number, fuso: string): string {
  const iso = new Date(instante).toISOString();
  const { dia, hora } = diaEHora(iso, fuso);
  if (dia !== diaEHora(new Date().toISOString(), fuso).dia) return `de ${diaEHoraPorExtenso(iso, fuso)}`;
  return `${/^0[01]/.test(hora) ? 'da' : 'das'} ${horaCurta(hora)}`;
}

interface SituacaoProps {
  semDado: boolean;
  semInternet: boolean;
  falhou: boolean;
  buscando: boolean;
  tentarDeNovo: () => void;
}

function Situacao({ semDado, semInternet, falhou, buscando, tentarDeNovo }: SituacaoProps) {
  if (semInternet) {
    return (
      <View style={estilo.situacao}>
        <Aviso tipo="atraso" titulo="Sem internet">
          {semDado
            ? 'A tela carrega sozinha quando a conexão voltar.'
            : 'Os dados abaixo podem estar antigos. A tela atualiza sozinha quando a conexão voltar.'}
        </Aviso>
      </View>
    );
  }
  if (falhou) {
    return (
      <View style={estilo.situacao}>
        <Aviso tipo="atraso" titulo={semDado ? 'Não deu para carregar' : 'Não atualizamos agora'}>
          {semDado
            ? 'Confira a internet. Se ela estiver boa, espere um minuto e tente de novo.'
            : 'Os dados abaixo podem estar antigos.'}
        </Aviso>
        <Botao rotulo="Tentar de novo" tipo="contorno" ocupado={buscando} aoTocar={tentarDeNovo} />
      </View>
    );
  }
  if (!semDado) return null;
  return (
    <View style={estilo.situacao}>
      <Texto papel="base">Carregando…</Texto>
    </View>
  );
}

const estilo = StyleSheet.create({
  bloco: {
    gap: tokens.espaco[3],
  },
  situacao: {
    gap: tokens.espaco[3],
    marginBottom: tokens.espaco[4],
  },
});
