import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AtivarAvisos } from '../componentes/AtivarAvisos';
import { type SituacaoMostrada, usarAvisos } from '../componentes/avisos';
import { usarFoco } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { Icone, type NomeIcone } from '../componentes/Icone';
import { Tela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { FolhaDaAparencia, FolhaDaSaida, ROTULO_DO_TEMA } from './Conta';

const AVISOS: Record<SituacaoMostrada, string> = {
  conferindo: 'Conferindo',
  ativo: 'Ligados neste aparelho',
  pedir: 'Desligados neste aparelho',
  desligado: 'Desligados neste aparelho',
  pendente: 'Ainda não chegam neste aparelho',
  negado: 'Bloqueados neste aparelho',
  instalar: 'Falta instalar a Lilica',
  indisponivel: 'Não chegam neste aparelho',
};

export function Mais() {
  const roteador = useRouter();
  const avisos = usarAvisos();
  const { preferencia } = usarTema();
  const [folha, setFolha] = useState<'avisos' | 'aparencia' | 'saida' | null>(null);
  const fechar = () => setFolha(null);
  return (
    <Tela titulo="Mais">
      <View>
        <Linha icone="equipe" rotulo="Equipe" apoio="Quem cuida junto com você" testID="mais-equipe" aoTocar={() => roteador.push('/equipe')} />
        <Linha icone="avisos" rotulo="Avisos" apoio={AVISOS[avisos.situacao]} testID="mais-avisos" aoTocar={() => setFolha('avisos')} />
        <Linha
          icone="pessoa"
          rotulo="Pessoa cuidada"
          apoio="Nome, alergias e hora do resumo"
          testID="mais-pessoa"
          aoTocar={() => roteador.push('/equipe/paciente')}
        />
        <Linha icone="aparencia" rotulo="Aparência" apoio={ROTULO_DO_TEMA[preferencia]} testID="mais-aparencia" aoTocar={() => setFolha('aparencia')} />
        <Linha icone="sair" rotulo="Sair da conta" testID="mais-sair" aoTocar={() => setFolha('saida')} />
      </View>
      <Folha aberta={folha === 'avisos'} titulo="Avisos" aoFechar={fechar}>
        <AtivarAvisos avisos={avisos} />
      </Folha>
      <FolhaDaAparencia aberta={folha === 'aparencia'} aoFechar={fechar} />
      <FolhaDaSaida aberta={folha === 'saida'} aoFechar={fechar} />
    </Tela>
  );
}

interface LinhaProps {
  icone: NomeIcone;
  rotulo: string;
  apoio?: string;
  testID: string;
  aoTocar: () => void;
}

function Linha({ icone, rotulo, apoio, testID, aoTocar }: LinhaProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  return (
    <Pressable
      testID={testID}
      role="button"
      aria-label={apoio ? `${rotulo}. ${apoio}` : rotulo}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.linha, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <Icone nome={icone} />
      <View style={estilo.flexivel}>
        <Texto papel="base" forte>
          {rotulo}
        </Texto>
        {apoio ? (
          <Texto papel="menor" cor="texto-2">
            {apoio}
          </Texto>
        ) : null}
      </View>
      <Icone nome="proximo" cor="texto-2" />
    </Pressable>
  );
}

const estilo = StyleSheet.create({
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    minHeight: 64,
    paddingVertical: tokens.espaco[3],
    borderBottomWidth: 1,
  },
  flexivel: {
    flex: 1,
    minWidth: 0,
  },
});
