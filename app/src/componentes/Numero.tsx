import { useId, useState, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import {
  compararQuantidade,
  ehCanonica,
  leiturasPossiveis,
  lerQuantidade,
  mostrarQuantidade,
  somarQuantidade,
  subtrairQuantidade,
} from '../formato/quantidade';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { ErroDeCampo } from './ErroDeCampo';
import { usarFoco } from './foco';
import { Icone } from './Icone';
import { Texto } from './Texto';

export interface NumeroProps {
  rotulo: string;
  valor: string;
  aoAlterar: (valor: string) => void;
  passo: string;
  minimo?: string;
  unidade?: string;
  erro?: string;
  testID?: string;
  // Para levar o foco ao primeiro campo com erro.
  ref?: Ref<TextInput>;
}

const TEXTO_ILEGIVEL = 'Escreva só números, com vírgula. Milhar vai sem ponto.';

// Quem digitou escolhe a leitura: o app só mostra as duas.
export function motivoDeNaoLer(texto: string): string {
  const leituras = leiturasPossiveis(texto);
  return leituras ? `Escreva ${leituras[0]} ou ${leituras[1]}.` : TEXTO_ILEGIVEL;
}

// Passo e mínimo vêm do código da tela. Valor inválido ali é erro de programação, não de pessoa.
function exigir(quantidade: string, nome: string): string {
  if (!ehCanonica(quantidade)) throw new Error(`${nome} inválido: ${quantidade}`);
  return quantidade;
}

// Quem digita vê o texto como escreveu ("0,", "0,50"). Quando o valor muda por fora
// (mais, menos ou o pai), o texto mostra o valor novo.
export function Numero({ rotulo, valor, aoAlterar, passo, minimo, unidade, erro, testID, ref }: NumeroProps) {
  const { cores } = usarTema();
  const [digitado, setDigitado] = useState(() => mostrarQuantidade(valor));
  const focoEntrada = usarFoco();
  const focoMenos = usarFoco();
  const focoMais = usarFoco();
  const idRotulo = useId();
  const idErro = useId();
  const idUnidade = useId();

  const passoCanonico = exigir(passo, 'passo');
  const piso = minimo === undefined ? '0' : exigir(minimo, 'minimo');
  const atual = ehCanonica(valor) ? valor : null;
  const exibido = (lerQuantidade(digitado) ?? '') === valor ? digitado : mostrarQuantidade(valor);
  // Texto que não dá para ler nunca passa calado: o pai recebe vazio e a pessoa vê o motivo.
  const ilegivel = exibido.trim() !== '' && lerQuantidade(exibido) === null;
  const mensagem = ilegivel ? motivoDeNaoLer(exibido) : erro;
  const temErro = Boolean(mensagem);
  const descricao = [unidade ? idUnidade : '', temErro ? idErro : ''].filter(Boolean).join(' ');
  const podeMenos = atual !== null && compararQuantidade(atual, piso) > 0;

  function entregar(novo: string) {
    setDigitado(mostrarQuantidade(novo));
    aoAlterar(novo);
  }

  function aoMais() {
    let novo = somarQuantidade(atual ?? '0', passoCanonico);
    if (novo === null) return;
    if (compararQuantidade(novo, piso) < 0) novo = piso;
    entregar(novo);
  }

  function aoMenos() {
    if (atual === null || !podeMenos) return;
    let novo = subtrairQuantidade(atual, passoCanonico);
    if (compararQuantidade(novo, piso) < 0) novo = piso;
    entregar(novo);
  }

  return (
    <View>
      <View style={estilo.rotulo}>
        <View nativeID={idRotulo}>
          <Texto papel="menor" forte>
            {rotulo}
          </Texto>
        </View>
        {unidade ? (
          <View nativeID={idUnidade}>
            <Texto papel="menor" cor="texto-2">
              {unidade}
            </Texto>
          </View>
        ) : null}
      </View>
      <View style={estilo.linha}>
        <Pressable
          role="button"
          aria-label={`Diminuir ${rotulo}`}
          aria-disabled={!podeMenos}
          disabled={!podeMenos}
          onPress={aoMenos}
          onFocus={focoMenos.onFocus}
          onBlur={focoMenos.onBlur}
          style={[estilo.passo, { borderColor: cores.contorno, backgroundColor: cores.superficie, opacity: podeMenos ? 1 : 0.5 }, focoMenos.contorno]}
        >
          <Icone nome="menos" cor="caneta" />
        </Pressable>
        <TextInput
          ref={ref}
          testID={testID}
          value={exibido}
          onChangeText={(texto) => {
            setDigitado(texto);
            aoAlterar(lerQuantidade(texto) ?? '');
          }}
          aria-label={rotulo}
          aria-labelledby={idRotulo}
          aria-invalid={temErro}
          aria-describedby={descricao || undefined}
          keyboardType="decimal-pad"
          inputMode="decimal"
          onFocus={focoEntrada.onFocus}
          onBlur={focoEntrada.onBlur}
          placeholderTextColor={cores['texto-2']}
          style={[
            estilo.entrada,
            { color: cores.texto, backgroundColor: cores.superficie, borderColor: temErro ? cores.vermelha : cores.contorno },
            focoEntrada.contorno,
          ]}
        />
        <Pressable
          role="button"
          aria-label={`Aumentar ${rotulo}`}
          onPress={aoMais}
          onFocus={focoMais.onFocus}
          onBlur={focoMais.onBlur}
          style={[estilo.passo, { borderColor: cores.contorno, backgroundColor: cores.superficie }, focoMais.contorno]}
        >
          <Icone nome="mais" cor="caneta" />
        </Pressable>
      </View>
      <ErroDeCampo id={idErro} texto={mensagem} />
    </View>
  );
}

const estilo = StyleSheet.create({
  rotulo: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: tokens.espaco[2],
    marginBottom: tokens.espaco[2],
  },
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
  },
  passo: {
    width: tokens.medida.alvoCampo,
    minHeight: tokens.medida.alvoCampo,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
  },
  entrada: {
    flex: 1,
    minWidth: 0,
    minHeight: tokens.medida.alvoCampo,
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[3],
    textAlign: 'center',
    fontFamily: 'RedditSans_700Bold',
    fontSize: tokens.texto.titulo.tamanho,
    fontVariant: ['tabular-nums'],
  },
});
