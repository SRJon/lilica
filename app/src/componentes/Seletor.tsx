import { useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { ErroDeCampo } from './ErroDeCampo';
import { DentroDaFolha, Folha } from './Folha';
import { Icone } from './Icone';
import { usarFoco } from './foco';
import { Texto } from './Texto';

export interface OpcaoSeletor<T extends string> {
  valor: T;
  rotulo: string;
  apoio?: string;
}

export interface SeletorProps<T extends string> {
  rotulo: string;
  opcoes: OpcaoSeletor<T>[];
  // Nada nasce escolhido: quem decide o valor inicial é a tela.
  valor: T | null;
  aoAlterar: (valor: T) => void;
  busca?: boolean;
  erro?: string;
  // Para levar o foco ao primeiro campo com erro: ele vai para o gatilho.
  ref?: Ref<FocoDoSeletor>;
}

export type FocoDoSeletor = { focus: () => void };

// Ignora acento e maiúscula na busca.
export function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

interface EventoDeTecla {
  key: string;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

// O gatilho abre a lista numa folha. Dentro de uma folha, a lista abre no fluxo. A lista é o listbox; a opção ativa é só anunciada.
export function Seletor<T extends string>({ rotulo, opcoes, valor, aoAlterar, busca = false, erro, ref }: SeletorProps<T>) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const focoDaBusca = usarFoco();
  const idRotulo = useId();
  const idErro = useId();
  const idLista = useId();
  const idOpcao = (indice: number) => `${idLista}-${indice}`;
  const [aberto, setAberto] = useState(false);
  const [termo, setTermo] = useState('');
  const [ativo, setAtivo] = useState(0);
  const noFluxo = useContext(DentroDaFolha);
  const gatilhoRef = useRef<View>(null);
  const buscaRef = useRef<TextInput>(null);
  const opcoesRef = useRef<(View | null)[]>([]);
  useImperativeHandle(ref, () => ({ focus: () => gatilhoRef.current?.focus() }), []);

  const filtradas = useMemo(() => {
    const busca_ = normalizar(termo.trim());
    return busca_ ? opcoes.filter((o) => normalizar(o.rotulo).includes(busca_)) : opcoes;
  }, [opcoes, termo]);

  const indice = Math.min(ativo, Math.max(filtradas.length - 1, 0));
  const escolhida = opcoes.find((o) => o.valor === valor) ?? null;

  // Sem busca, a opção ativa recebe o foco. Com busca, o foco fica no campo.
  useEffect(() => {
    if (!aberto || busca) return;
    const alvo = opcoesRef.current[indice] as unknown as { focus?: () => void } | null | undefined;
    alvo?.focus?.();
  }, [aberto, busca, indice]);

  // No fluxo não há Modal para avisar que abriu.
  useEffect(() => {
    if (aberto && noFluxo && busca && Platform.OS === 'web') buscaRef.current?.focus();
  }, [aberto, noFluxo, busca]);

  // Com busca, o foco fica no campo, e a opção ativa precisa ser trazida para a vista.
  useEffect(() => {
    if (!aberto || !busca || Platform.OS !== 'web') return;
    const alvo = opcoesRef.current[indice] as unknown as { scrollIntoView?: (o: object) => void } | null | undefined;
    alvo?.scrollIntoView?.({ block: 'nearest' });
  }, [aberto, busca, indice]);

  function abrir() {
    const posicao = opcoes.findIndex((o) => o.valor === valor);
    setTermo('');
    setAtivo(Math.max(0, posicao));
    setAberto(true);
  }

  function focarAoAbrir() {
    // No celular, a busca espera o toque: o teclado aberto esconderia metade da lista.
    if (busca && Platform.OS !== 'web') return;
    const alvo = busca ? buscaRef.current : (opcoesRef.current[indice] as unknown as { focus?: () => void } | null);
    alvo?.focus?.();
  }

  function fechar() {
    setAberto(false);
    // O Modal devolve o foco sozinho. No fluxo, quem devolve é o Seletor.
    if (noFluxo && Platform.OS === 'web') gatilhoRef.current?.focus();
  }

  function escolher(posicao: number) {
    const opcao = filtradas[posicao];
    if (!opcao) return;
    aoAlterar(opcao.valor);
    fechar();
  }

  function mover(passo: number) {
    const total = filtradas.length;
    if (total === 0) return;
    setAtivo((indice + passo + total) % total);
  }

  // Esc é do Modal, que fecha só a folha de cima.
  // Teclado e papel listbox não estão nos tipos do RN. RNW os entrega ao DOM; nativo ignora.
  function aoTeclar(evento: EventoDeTecla) {
    const ultimo = Math.max(filtradas.length - 1, 0);
    switch (evento.key) {
      case 'ArrowDown':
        mover(1);
        break;
      case 'ArrowUp':
        mover(-1);
        break;
      case 'Home':
        setAtivo(0);
        break;
      case 'End':
        setAtivo(ultimo);
        break;
      case 'Enter':
        escolher(indice);
        break;
      default:
        return;
    }
    evento.preventDefault?.();
  }

  // O TextInput da web não repassa onKeyDown. Home e End ficam com o cursor do texto, e
  // Enter chega por onSubmitEditing, que vale também no teclado do Android.
  function aoTeclarNaBusca(evento: NativeSyntheticEvent<TextInputKeyPressEventData>) {
    const { key } = evento.nativeEvent;
    if (key === 'ArrowDown' || key === 'ArrowUp') aoTeclar({ key, preventDefault: () => evento.preventDefault() });
  }

  function aoTeclarNoGatilho(evento: EventoDeTecla) {
    if (aberto || (evento.key !== ' ' && evento.key !== 'ArrowDown')) return;
    evento.preventDefault?.();
    abrir();
  }

  // No fluxo, Esc fecha só a lista: o evento não pode chegar ao Modal da folha.
  function aoSoltarTecla(evento: EventoDeTecla) {
    if (evento.key !== 'Escape' || !aberto || !noFluxo) return;
    evento.stopPropagation?.();
    fechar();
  }

  const mostrado = escolhida ? escolhida.rotulo : 'Escolha uma opção';
  const tecladoDoGatilho = { onKeyDown: aoTeclarNoGatilho } as object;
  const tecladoDoSeletor = { onKeyUp: aoSoltarTecla } as object;
  // No Android, o rótulo esconde o texto de dentro: o valor vai à parte.
  const valorNativo = Platform.OS === 'web' ? {} : { accessibilityValue: { text: mostrado } };
  const tecladoWeb = { onKeyDown: aoTeclar } as object;
  const papelLista = { role: 'listbox' } as object;
  const temErro = Boolean(erro);

  const lista = (
    <>
      {busca ? (
        <TextInput
          ref={buscaRef}
          value={termo}
          onChangeText={(texto) => {
            setTermo(texto);
            setAtivo(0);
          }}
          placeholder="Buscar"
          aria-label={`Buscar em ${rotulo}`}
          aria-controls={idLista}
          aria-activedescendant={filtradas.length > 0 ? idOpcao(indice) : undefined}
          placeholderTextColor={cores['texto-2']}
          autoCorrect={false}
          onFocus={focoDaBusca.onFocus}
          onBlur={focoDaBusca.onBlur}
          onKeyPress={aoTeclarNaBusca}
          onSubmitEditing={() => escolher(indice)}
          style={[
            estilo.busca,
            { color: cores.texto, backgroundColor: cores.superficie, borderColor: cores.contorno },
            focoDaBusca.contorno,
          ]}
        />
      ) : null}
      {filtradas.length === 0 ? (
        <Texto papel="menor">Nenhuma opção com esse nome.</Texto>
      ) : (
        <View
          {...papelLista}
          aria-label={`Opções de ${rotulo}`}
          nativeID={idLista}
          {...tecladoWeb}
          style={estilo.lista}
        >
          {filtradas.map((opcao, posicao) => {
            const selecionada = opcao.valor === valor;
            const ativa = posicao === indice;
            return (
              <Pressable
                key={opcao.valor}
                ref={(el) => {
                  opcoesRef.current[posicao] = el;
                }}
                role="option"
                aria-label={opcao.apoio ? `${opcao.rotulo}. ${opcao.apoio}` : opcao.rotulo}
                aria-selected={selecionada}
                nativeID={idOpcao(posicao)}
                onPress={() => escolher(posicao)}
                style={[
                  estilo.opcao,
                  {
                    backgroundColor: selecionada ? cores['caneta-fraca'] : 'transparent',
                    borderColor: ativa ? cores.caneta : 'transparent',
                  },
                ]}
              >
                <View style={[estilo.encolhe, estilo.textos]}>
                  <Texto papel="base" cor={selecionada ? 'caneta' : 'texto'} forte={selecionada}>
                    {opcao.rotulo}
                  </Texto>
                  {opcao.apoio ? (
                    <Texto papel="menor" cor="texto-2">
                      {opcao.apoio}
                    </Texto>
                  ) : null}
                </View>
                {selecionada ? <Icone nome="marcado" cor="caneta" tamanho={22} /> : null}
              </Pressable>
            );
          })}
        </View>
      )}
    </>
  );

  return (
    <View style={estilo.seletor} {...tecladoDoSeletor}>
      <View nativeID={idRotulo}>
        <Texto papel="menor" forte>
          {rotulo}
        </Texto>
      </View>
      <Pressable
        ref={gatilhoRef}
        role="combobox"
        aria-label={rotulo}
        aria-expanded={aberto}
        aria-controls={idLista}
        aria-invalid={temErro}
        aria-describedby={temErro ? idErro : undefined}
        {...valorNativo}
        {...tecladoDoGatilho}
        onPress={aberto && noFluxo ? fechar : abrir}
        onFocus={foco.onFocus}
        onBlur={foco.onBlur}
        style={[
          estilo.gatilho,
          { backgroundColor: cores.superficie, borderColor: temErro ? cores.vermelha : cores.contorno },
          foco.contorno,
        ]}
      >
        <View style={estilo.encolhe}>
          <Texto papel="base" cor={escolhida ? 'texto' : 'texto-2'}>
            {mostrado}
          </Texto>
        </View>
        <Icone nome="abrir" tamanho={20} />
      </Pressable>
      <ErroDeCampo id={idErro} texto={erro} />

      {noFluxo ? (
        aberto ? (
          <View style={[estilo.fluxo, { borderColor: cores.contorno, backgroundColor: cores.superficie }]}>{lista}</View>
        ) : null
      ) : (
        <Folha aberta={aberto} titulo={rotulo} aoFechar={fechar} aoAbrir={focarAoAbrir}>
          {lista}
        </Folha>
      )}
    </View>
  );
}

const estilo = StyleSheet.create({
  seletor: {
    gap: tokens.espaco[2],
  },
  encolhe: {
    flexShrink: 1,
  },
  gatilho: {
    minHeight: tokens.medida.alvoCampo,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaco[2],
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[3],
    paddingVertical: tokens.espaco[2],
  },
  busca: {
    minHeight: tokens.medida.alvoCampo,
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[3],
    marginBottom: tokens.espaco[3],
    fontFamily: 'RedditSans_400Regular',
    fontSize: tokens.texto.base.tamanho,
  },
  fluxo: {
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    padding: tokens.espaco[2],
  },
  lista: {
    gap: tokens.espaco[1],
  },
  opcao: {
    // A borda na cor caneta já marca a opção ativa. O contorno do navegador ficaria por cima.
    outlineWidth: 0,
    minHeight: tokens.medida.alvoToque,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.espaco[2],
    borderWidth: 2,
    borderRadius: tokens.raio.item,
    paddingVertical: tokens.espaco[2],
    paddingHorizontal: tokens.espaco[3],
  },
  textos: {
    gap: tokens.espaco[1],
  },
});
