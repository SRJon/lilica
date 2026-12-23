import { StyleSheet, View } from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';
import { Botao } from './Botao';
import { Icone, type NomeIcone } from './Icone';
import { Texto } from './Texto';

export type TipoAviso = 'marca' | 'atraso';

export interface AvisoProps {
  tipo: TipoAviso;
  titulo: string;
  children?: string;
  acao?: { rotulo: string; aoTocar: () => void };
}

// Cada tipo tem ícone e título em texto: a cor sozinha não diz o estado.
const CONFIG: Record<TipoAviso, { fundo: NomeCor; cor: NomeCor; icone: NomeIcone }> = {
  marca: { fundo: 'marca', cor: 'sobre-marca', icone: 'ocorrencia' },
  atraso: { fundo: 'vermelha-fraca', cor: 'vermelha', icone: 'doseAtrasada' },
};

// Só o atraso é alerta. No Android, o papel sozinho não anuncia: aviso que aparece depois da
// tela pronta, como erro de envio, vai dentro de <RegiaoViva urgente>.
export function Aviso({ tipo, titulo, children, acao }: AvisoProps) {
  const { cores } = usarTema();
  const { fundo, cor, icone } = CONFIG[tipo];
  return (
    <View
      testID={`aviso-${tipo}`}
      role={tipo === 'atraso' ? 'alert' : undefined}
      style={[estilo.base, { backgroundColor: cores[fundo] }]}
    >
      <View style={estilo.linha}>
        <Icone nome={icone} cor={cor} />
        <View style={estilo.corpo}>
          <Texto papel="base" cor={cor} forte>
            {titulo}
          </Texto>
          {children ? (
            <Texto papel="menor" cor={cor}>
              {children}
            </Texto>
          ) : null}
          {acao ? <Botao tipo="contorno" cor={cor} rotulo={acao.rotulo} aoTocar={acao.aoTocar} /> : null}
        </View>
      </View>
    </View>
  );
}

const estilo = StyleSheet.create({
  base: {
    borderRadius: tokens.raio.controle,
    padding: tokens.espaco[4],
  },
  linha: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: tokens.espaco[3],
  },
  corpo: {
    flex: 1,
    flexShrink: 1,
    gap: tokens.espaco[2],
  },
});
