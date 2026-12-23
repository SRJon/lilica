import { useId, useState, type Ref } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Botao } from './Botao';
import { ErroDeCampo } from './ErroDeCampo';
import { usarFoco } from './foco';
import { Texto } from './Texto';

const ALTURA_DA_LINHA = 26;

// `numero` abre o teclado com vírgula, sem mais nem menos. Quem lê e valida o texto é a tela.
export type TipoCampo = 'texto' | 'telefone' | 'numero';

const TECLADO = { texto: 'default', telefone: 'phone-pad', numero: 'decimal-pad' } as const;

export interface CampoProps {
  rotulo: string;
  valor: string;
  aoAlterar: (valor: string) => void;
  erro?: string;
  senha?: boolean;
  // Senha que a pessoa está criando: o gerenciador oferece uma nova, e não a guardada.
  senhaNova?: boolean;
  tipo?: TipoCampo;
  // Enter no teclado. Só o último campo do formulário costuma enviar.
  aoEnviar?: () => void;
  testID?: string;
  // Dica curta embaixo do campo. O erro toma o lugar dela.
  apoio?: string;
  // Texto livre: altura inicial em linhas, que cresce com o texto. Enter quebra a linha e não envia.
  linhas?: number;
  // Para levar o foco ao primeiro campo com erro.
  ref?: Ref<TextInput>;
}

// Rótulo em cima, erro embaixo, em texto. A cor sozinha não mostra erro.
// aria-describedby e aria-invalid valem na web. No Android, o anúncio vem da região viva do erro.
export function Campo({ rotulo, valor, aoAlterar, erro, senha: comSenha = false, senhaNova = false, tipo = 'texto', aoEnviar, testID, apoio, linhas, ref }: CampoProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const [mostrando, setMostrando] = useState(false);
  const idRotulo = useId();
  const idErro = useId();
  const idApoio = useId();
  const temErro = Boolean(erro);
  const senha = comSenha || senhaNova;
  const oculta = senha && !mostrando;

  return (
    <View style={estilo.campo}>
      <View nativeID={idRotulo}>
        <Texto papel="menor" forte>
          {rotulo}
        </Texto>
      </View>
      <View>
        <TextInput
          ref={ref}
          testID={testID}
          multiline={linhas !== undefined}
          value={valor}
          onChangeText={aoAlterar}
          onSubmitEditing={linhas === undefined ? aoEnviar : undefined}
          aria-label={rotulo}
          aria-labelledby={idRotulo}
          aria-invalid={temErro}
          aria-describedby={temErro ? idErro : apoio ? idApoio : undefined}
          secureTextEntry={oculta}
          {...digitacaoDe(tipo, senha, senhaNova)}
          onFocus={foco.onFocus}
          onBlur={foco.onBlur}
          placeholderTextColor={cores['texto-2']}
          style={[
            estilo.entrada,
            {
              color: cores.texto,
              backgroundColor: cores.superficie,
              borderColor: temErro ? cores.vermelha : cores.contorno,
            },
            linhas === undefined ? null : [estilo.livre, { minHeight: linhas * ALTURA_DA_LINHA + 2 * tokens.espaco[3] }],
            foco.contorno,
          ]}
        />
        <ErroDeCampo id={idErro} texto={erro} />
        {apoio && !temErro ? (
          <View nativeID={idApoio} style={estilo.apoio}>
            <Texto papel="menor" cor="texto-2">
              {apoio}
            </Texto>
          </View>
        ) : null}
      </View>
      {senha ? <MostrarSenha mostrando={mostrando} aoTocar={() => setMostrando(!mostrando)} /> : null}
    </View>
  );
}

// Teclado, corretor e preenchimento automático.
function digitacaoDe(tipo: TipoCampo, senha: boolean, senhaNova: boolean) {
  const telefone = tipo === 'telefone';
  return {
    keyboardType: TECLADO[tipo],
    autoComplete: senhaNova ? 'new-password' : senha ? 'current-password' : telefone ? 'username' : 'off',
    // Senha visível não passa pelo corretor, que guardaria o texto.
    autoCorrect: !senha,
    autoCapitalize: senha || telefone ? 'none' : 'sentences',
  } as const;
}

function MostrarSenha({ mostrando, aoTocar }: { mostrando: boolean; aoTocar: () => void }) {
  return (
    <Botao
      rotulo={mostrando ? 'Ocultar senha' : 'Mostrar senha'}
      icone={mostrando ? 'ocultarSenha' : 'mostrarSenha'}
      tipo="texto"
      aoTocar={aoTocar}
    />
  );
}

const estilo = StyleSheet.create({
  campo: {
    gap: tokens.espaco[2],
  },
  entrada: {
    minHeight: tokens.medida.alvoCampo,
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[3],
    fontFamily: 'RedditSans_400Regular',
    fontSize: tokens.texto.base.tamanho,
  },
  livre: {
    paddingVertical: tokens.espaco[3],
    textAlignVertical: 'top',
    lineHeight: ALTURA_DA_LINHA,
    // Na web, a caixa cresce com o texto. O Android já faz isso.
    fieldSizing: 'content',
  } as object,
  apoio: {
    marginTop: tokens.espaco[2],
  },
});
