import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { type Avisos, usarAvisos } from './avisos';
import { Aviso } from './Aviso';
import { Botao } from './Botao';
import { Icone } from './Icone';
import { PassosDosAvisos } from './PassosDosAvisos';
import { usarRecado } from './Recado';
import { RegiaoViva } from './RegiaoViva';
import { Texto } from './Texto';

// Do aparelho, e não da pessoa: o convite é sobre este aparelho.
const CHAVE_ADIADO = 'lilica.avisos.convite.adiado';
const PRAZO_MS = 7 * 86_400_000;

// `undefined` até a leitura terminar: o convite não pisca para quem já adiou.
function usarAdiamento() {
  const [adiadoEm, setAdiadoEm] = useState<string | null>();
  useEffect(() => {
    let vivo = true;
    AsyncStorage.getItem(CHAVE_ADIADO)
      .catch(() => null)
      .then((lido) => {
        if (vivo) setAdiadoEm(lido);
      });
    return () => {
      vivo = false;
    };
  }, []);
  function adiar(): void {
    const agora = new Date().toISOString();
    setAdiadoEm(agora);
    // Sem gravação, vale até o app fechar.
    AsyncStorage.setItem(CHAVE_ADIADO, agora).catch(() => undefined);
  }
  return { adiadoEm, adiar };
}

// `agora` é o relógio da tela, que anda por minuto: o toque de há pouco fica no futuro dele. Momento muito
// à frente é relógio do aparelho que voltou no tempo, e não esconde o convite.
function escondido(adiadoEm: string | null, agora: string): boolean {
  if (!adiadoEm) return false;
  return Math.abs(Date.parse(agora) - Date.parse(adiadoEm)) < PRAZO_MS;
}

// `pendente` já tem a permissão, e o app tenta sozinho: só aparece se o toque em Ligar avisos falhou.
function podeAgir({ situacao, falha }: Avisos): boolean {
  return ['pedir', 'desligado', 'negado', 'instalar'].includes(situacao) || (situacao === 'pendente' && falha !== null);
}

export function ConviteDosAvisos({ agora }: { agora: string }) {
  const { cores } = usarTema();
  const avisos = usarAvisos();
  const { adiadoEm, adiar } = usarAdiamento();
  const mostraRecado = usarRecado();
  if (adiadoEm === undefined || escondido(adiadoEm, agora) || !podeAgir(avisos)) return null;

  const { situacao, falha, ocupado, ligar } = avisos;
  const comPassos = situacao === 'negado' || situacao === 'instalar';
  return (
    <View testID="hoje-convite-avisos" style={[estilo.convite, { backgroundColor: cores.superficie, borderColor: cores.linha }]}>
      <View style={estilo.titulo}>
        <Icone nome="avisos" />
        <View style={estilo.flexivel}>
          <Texto papel="base" forte>
            Receba o lembrete na hora da dose
          </Texto>
        </View>
      </View>
      {comPassos ? (
        <Texto papel="base">
          {situacao === 'negado' ? 'Os avisos estão bloqueados neste aparelho. Para liberar:' : 'No iPhone, instale a Lilica primeiro:'}
        </Texto>
      ) : null}
      <PassosDosAvisos situacao={situacao} />
      <View style={[estilo.acoes, comPassos ? estilo.soTexto : null]}>
        {comPassos ? null : (
          <Botao
            rotulo="Ligar avisos"
            ocupado={ocupado}
            aoTocar={() =>
              void ligar().then((recebe) => {
                if (recebe) mostraRecado('Avisos ligados neste aparelho');
              })
            }
          />
        )}
        <Botao
          tipo="texto"
          rotulo="Agora não"
          desabilitado={ocupado}
          aoTocar={() => {
            adiar();
            mostraRecado('Para ligar depois, abra Mais e toque em Avisos');
          }}
        />
      </View>
      {/* A região fica montada, e vazia não ocupa lugar: por isso é a última. */}
      <RegiaoViva urgente>{falha ? <Aviso tipo="atraso" titulo={falha} /> : null}</RegiaoViva>
    </View>
  );
}

const estilo = StyleSheet.create({
  convite: {
    gap: tokens.espaco[3],
    borderWidth: 1,
    borderRadius: tokens.raio.controle,
    padding: tokens.espaco[4],
  },
  titulo: {
    flexDirection: 'row',
    gap: tokens.espaco[3],
  },
  flexivel: {
    flex: 1,
    minWidth: 0,
  },
  acoes: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: tokens.espaco[2],
  },
  // Desconta o recuo interno do botão de texto, para alinhar com os passos.
  soTexto: {
    marginLeft: -tokens.espaco[4],
  },
});
