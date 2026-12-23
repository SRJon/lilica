import { useContext, useEffect, useId, useRef, useState, type Ref } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { horaCompleta, horaImpossivel, mascararHora, normalizarHora } from '../formato/tempo';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { ErroDeCampo } from './ErroDeCampo';
import { DentroDaFolha, Folha, RolarNaFolha } from './Folha';
import { Icone } from './Icone';
import { Relogio } from './Relogio';
import { usarFoco } from './foco';
import { Texto } from './Texto';

export interface HoraProps {
  rotulo: string;
  // HH:MM, ou vazio quando não há hora legível. Quem passa a hora atual é a tela.
  hora: string;
  aoAlterar: (hora: string) => void;
  erro?: string;
  // Para levar o foco ao primeiro campo com erro.
  ref?: Ref<TextInput>;
}

const TEXTO_INCOMPLETA = 'Escreva a hora e os minutos, como 09:30.';
const TEXTO_IMPOSSIVEL = 'Essa hora não existe. Use de 00:00 a 23:59.';

// Dois caminhos: digitar só os números, com os dois-pontos automáticos, ou tocar no relógio.
// Quando a hora muda por fora (o relógio ou a tela), o texto mostra a hora nova.
export function Hora({ rotulo, hora, aoAlterar, erro, ref }: HoraProps) {
  const { cores } = usarTema();
  const [digitado, setDigitado] = useState(hora);
  // No meio da digitação, "09:3" ainda não é erro. O motivo aparece quando a pessoa sai do campo.
  const [digitando, setDigitando] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [folhaPronta, setFolhaPronta] = useState(false);
  const noFluxo = useContext(DentroDaFolha);
  const rolarAte = useContext(RolarNaFolha);
  const campoRef = useRef<View>(null);
  const botaoRef = useRef<View>(null);
  const focoEntrada = usarFoco();
  const focoRelogio = usarFoco();
  const idRotulo = useId();
  const idErro = useId();

  const exibido = horaCompleta(digitado) === hora ? digitado : hora;
  const mensagem = queixaDe(exibido, digitando) ?? erro;
  const temErro = Boolean(mensagem);

  // No fluxo, o relógio abriria cortado no fim da folha: ela rola até o campo, depois do layout.
  useEffect(() => {
    if (!aberto || !noFluxo) return undefined;
    const quadro = requestAnimationFrame(() => rolarAte(campoRef.current));
    return () => cancelAnimationFrame(quadro);
  }, [aberto, noFluxo, rolarAte]);

  function aoSairDoCampo() {
    focoEntrada.onBlur();
    setDigitando(false);
    // O valor na tela, e não o último digitado: a hora pode ter mudado por fora.
    const normalizada = normalizarHora(exibido);
    if (normalizada === null) return;
    setDigitado(normalizada);
    if (normalizada !== hora) aoAlterar(normalizada);
  }

  function abrir() {
    // No celular, o teclado aberto cobriria o mostrador.
    Keyboard.dismiss();
    setAberto(true);
  }

  function fechar() {
    setAberto(false);
    setFolhaPronta(false);
    if (noFluxo && Platform.OS === 'web') botaoRef.current?.focus();
  }

  function escolher(nova: string) {
    setDigitado(nova);
    aoAlterar(nova);
    fechar();
  }

  // Esc é do Modal. No fluxo, Esc fecha só o relógio, e o evento não chega à folha de fora.
  function aoSoltarTecla(evento: { key: string; stopPropagation?: () => void }) {
    if (evento.key !== 'Escape' || !aberto || !noFluxo) return;
    evento.stopPropagation?.();
    fechar();
  }

  const relogio = <Relogio hora={hora} aoEscolher={escolher} pronto={noFluxo || folhaPronta} />;

  return (
    <View ref={campoRef} style={estilo.campo} {...({ onKeyUp: aoSoltarTecla } as object)}>
      <View nativeID={idRotulo}>
        <Texto papel="menor" forte>
          {rotulo}
        </Texto>
      </View>
      <View style={estilo.linha}>
        <TextInput
          ref={ref}
          value={exibido}
          onChangeText={(texto) => {
            const mascarado = mascararHora(texto, exibido);
            setDigitando(true);
            setDigitado(mascarado);
            aoAlterar(horaCompleta(mascarado));
          }}
          // Tocar no campo seleciona a hora: digitar troca, sem apagar antes.
          selectTextOnFocus
          aria-label={rotulo}
          aria-labelledby={idRotulo}
          aria-invalid={temErro}
          aria-describedby={temErro ? idErro : undefined}
          keyboardType="number-pad"
          autoComplete="off"
          onFocus={focoEntrada.onFocus}
          onBlur={aoSairDoCampo}
          placeholder="Ex.: 14:30"
          placeholderTextColor={cores['texto-2']}
          style={[
            estilo.entrada,
            exibido === '' ? null : estilo.preenchida,
            { color: cores.texto, backgroundColor: cores.superficie, borderColor: temErro ? cores.vermelha : cores.contorno },
            focoEntrada.contorno,
          ]}
        />
        <Pressable
          ref={botaoRef}
          role="button"
          aria-label={`${rotulo}: escolher no relógio`}
          aria-haspopup="dialog"
          aria-expanded={aberto}
          onPress={aberto && noFluxo ? fechar : abrir}
          onFocus={focoRelogio.onFocus}
          onBlur={focoRelogio.onBlur}
          style={[estilo.relogio, { borderColor: cores.contorno, backgroundColor: cores.superficie }, focoRelogio.contorno]}
        >
          <Icone nome="hora" cor="caneta" />
        </Pressable>
      </View>
      <ErroDeCampo id={idErro} texto={mensagem} />
      {noFluxo ? (
        aberto ? relogio : null
      ) : (
        <Folha aberta={aberto} titulo={rotulo} aoFechar={fechar} aoAbrir={() => setFolhaPronta(true)}>
          {relogio}
        </Folha>
      )}
    </View>
  );
}

// Hora que não existe acusa já na digitação. Hora pela metade espera a pessoa sair do campo.
function queixaDe(texto: string, digitando: boolean): string | undefined {
  if (horaImpossivel(texto)) return TEXTO_IMPOSSIVEL;
  return !digitando && texto.trim() !== '' && normalizarHora(texto) === null ? TEXTO_INCOMPLETA : undefined;
}

const estilo = StyleSheet.create({
  campo: {
    gap: tokens.espaco[2],
  },
  linha: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: tokens.espaco[2],
  },
  relogio: {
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
    fontFamily: 'RedditSans_400Regular',
    fontSize: tokens.texto.base.tamanho,
    fontVariant: ['tabular-nums'],
  },
  preenchida: {
    fontFamily: 'RedditSans_700Bold',
    fontSize: tokens.texto.titulo.tamanho,
  },
});
