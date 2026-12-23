import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { atualizarEu, usarSessao } from '../api/sessao';
import { pedir } from '../api/cliente';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { MolduraDeAcesso } from '../componentes/MolduraDeAcesso';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Texto } from '../componentes/Texto';
import { tokens } from '../tema/tokens';

// RASCUNHO: este texto espera a aprovação do humano antes da publicação. Não invente base legal,
// prazo nem nome de empresa aqui; quando o texto final chegar, ele substitui este arquivo inteiro.
export function TextoDoTermo() {
  return (
    <View style={estilo.texto}>
      <Texto papel="base">
        O Lilica guarda os dados de saúde da pessoa cuidada: os remédios, as doses e os registros que a equipe faz. Guarda também
        o nome e o telefone de cada pessoa da equipe.
      </Texto>
      <Texto papel="base">
        Só a equipe da pessoa cuidada vê esses dados. O servidor fica na Alemanha.
      </Texto>
      <Texto papel="base">
        O responsável pode exportar ou apagar todos os dados da pessoa cuidada.
      </Texto>
      <Texto papel="base">
        O app não calcula nem sugere dose.
      </Texto>
    </View>
  );
}

const MENSAGEM_DE_ERRO = 'Não deu para aceitar o termo agora. Tente de novo em instantes.';

export function Termo() {
  const roteador = useRouter();
  const sessao = usarSessao();
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<string>();
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const pendente = sessao.estado === 'termo';

  async function aceitar(): Promise<void> {
    if (travado.current) return;
    travado.current = true;
    setEnviando(true);
    setAviso(undefined);
    try {
      await pedir<void>('POST', '/api/eu/termo');
      // Sem o Eu relido, a pessoa fica presa no estado `termo`.
      await atualizarEu();
      roteador.replace('/');
    } catch {
      setAviso(MENSAGEM_DE_ERRO);
    } finally {
      travado.current = false;
      setEnviando(false);
    }
  }

  return (
    <MolduraDeAcesso titulo="Termo de uso dos dados">
      <RegiaoViva urgente>
        {aviso ? (
          <Aviso tipo="atraso" titulo="Não deu para continuar">
            {aviso}
          </Aviso>
        ) : null}
      </RegiaoViva>
      <TextoDoTermo />
      {pendente ? (
        <Botao tipo="cheio" rotulo="Aceitar e continuar" aoTocar={() => void aceitar()} ocupado={enviando} testID="termo-acao" />
      ) : (
        <Botao tipo="contorno" rotulo="Voltar" aoTocar={() => (roteador.canGoBack() ? roteador.back() : roteador.replace('/'))} />
      )}
    </MolduraDeAcesso>
  );
}

const estilo = StyleSheet.create({
  texto: {
    gap: tokens.espaco[4],
  },
});
