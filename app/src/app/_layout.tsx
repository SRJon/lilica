import { Component, Suspense, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Stack, SplashScreen } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import {
  RedditSans_400Regular,
  RedditSans_700Bold,
} from '@expo-google-fonts/reddit-sans';
import { QueryClientProvider, QueryErrorResetBoundary } from '@tanstack/react-query';
import { SemPaciente } from '../api/cliente';
import { usarConsultaAposEnvio } from '../api/aposEnvio';
import { usarFila } from '../api/fila';
import { consultas, sair } from '../api/sessao';
// As rotas carregam sob demanda, e a limpeza da cópia exportada precisa valer desde a partida.
import '../arquivo/entregar';
import { Botao } from '../componentes/Botao';
import { Carregando } from '../componentes/Carregando';
import { Guarda } from '../componentes/Guarda';
import { LigarAvisos } from '../componentes/LigarAvisos';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { ProvedorDeRecado } from '../componentes/Recado';
import { RecadosDaConta } from '../componentes/RecadosDaConta';
import { Texto } from '../componentes/Texto';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';

SplashScreen.preventAutoHideAsync();

export default function RaizLayout() {
  const [fontesCarregadas, erroFontes] = useFonts({
    RedditSans_400Regular,
    RedditSans_700Bold,
  });
  const { cores, escuro } = usarTema();

  useEffect(() => {
    if (fontesCarregadas || erroFontes) void SplashScreen.hideAsync();
  }, [fontesCarregadas, erroFontes]);

  if (!fontesCarregadas && !erroFontes) return null;

  return (
    <QueryClientProvider client={consultas}>
      <ProvedorDeRecado>
        <QueryErrorResetBoundary>
          {({ reset }) => (
            <LimiteDeErro aoTentar={reset}>
              <Suspense fallback={<Carregando />}>
                <StatusBar style={escuro ? 'light' : 'dark'} />
                <FilaLigada />
                <RecadosDaConta />
                <LigarAvisos />
                <Stack
                  screenLayout={({ route, children }) => <Guarda rota={route.name}>{children}</Guarda>}
                  screenOptions={{
                    headerShown: false,
                    contentStyle: { backgroundColor: cores.fundo },
                  }}
                />
              </Suspense>
            </LimiteDeErro>
          )}
        </QueryErrorResetBoundary>
      </ProvedorDeRecado>
    </QueryClientProvider>
  );
}

// A fila envia com qualquer tela aberta, porque alguém a escuta desde o começo.
function FilaLigada() {
  usarFila();
  usarConsultaAposEnvio();
  return null;
}

interface LimiteProps {
  // Limpa o erro das consultas antes de montar a tela de novo.
  aoTentar: () => void;
  children: ReactNode;
}

interface LimiteEstado {
  falhou: boolean;
  semPaciente: boolean;
}

// Limite de erro: a mensagem do erro nunca aparece na tela, só a frase fixa.
class LimiteDeErro extends Component<LimiteProps, LimiteEstado> {
  state: LimiteEstado = { falhou: false, semPaciente: false };

  static getDerivedStateFromError(erro: unknown): LimiteEstado {
    return { falhou: true, semPaciente: erro instanceof SemPaciente };
  }

  tentarDeNovo = (): void => {
    this.props.aoTentar();
    this.setState({ falhou: false, semPaciente: false });
  };

  render(): ReactNode {
    if (this.state.semPaciente) return <SemNinguem aoSair={this.tentarDeNovo} />;
    if (this.state.falhou) return <FalhaInesperada aoTentar={this.tentarDeNovo} />;
    return this.props.children;
  }
}

function FalhaInesperada({ aoTentar }: { aoTentar: () => void }) {
  const { cores } = usarTema();
  return (
    <View style={[estilo.centro, { backgroundColor: cores.fundo }]}>
      <RegiaoViva urgente>
        <Texto papel="titulo" forte>
          Não deu para abrir o app
        </Texto>
        <Texto papel="menor" cor="texto-2">
          Confira a internet. Se ela estiver boa, tente de novo.
        </Texto>
      </RegiaoViva>
      <Botao tipo="cheio" rotulo="Tentar de novo" aoTocar={aoTentar} />
    </View>
  );
}

// A conta existe, e nenhuma equipe a inclui. Acontece com quem foi removido.
function SemNinguem({ aoSair }: { aoSair: () => void }) {
  const { cores } = usarTema();
  const [falhou, setFalhou] = useState(false);
  return (
    <View style={[estilo.centro, { backgroundColor: cores.fundo }]}>
      <Texto papel="titulo" forte>
        Você não está em nenhuma equipe
      </Texto>
      <Texto papel="menor" cor="texto-2">
        Peça um convite ao responsável pela pessoa cuidada.
      </Texto>
      <RegiaoViva urgente>
        {falhou ? <Texto papel="menor">Não deu para sair. Confira a internet e tente de novo.</Texto> : null}
      </RegiaoViva>
      <Botao
        tipo="cheio"
        rotulo="Sair"
        aoTocar={() => {
          setFalhou(false);
          sair().then(aoSair, () => setFalhou(true));
        }}
      />
    </View>
  );
}

const estilo = StyleSheet.create({
  centro: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: tokens.espaco[4],
    gap: tokens.espaco[4],
  },
});
