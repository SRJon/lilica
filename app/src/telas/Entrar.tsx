import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { FalhaDaApi, SemRede } from '../api/cliente';
import { entrar, usarSessao } from '../api/sessao';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { MolduraDeAcesso } from '../componentes/MolduraDeAcesso';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Texto } from '../componentes/Texto';
import { lerTelefone } from '../formato/telefone';
import { tokens } from '../tema/tokens';

const MENSAGEM_TELEFONE = 'Digite o telefone com DDD, como (11) 90000-0001.';
const MENSAGEM_SENHA = 'Digite a senha.';

type AvisoDeErro = { titulo: string; frase: string };

// Frase própria para cada caso. Código técnico e o que a pessoa digitou não aparecem aqui.
function avisoDe(erro: unknown): AvisoDeErro {
  if (erro instanceof SemRede) {
    return { titulo: 'Sem conexão', frase: 'Confira o Wi-Fi ou os dados do celular e tente de novo.' };
  }
  if (erro instanceof FalhaDaApi) {
    if (erro.status === 401 && erro.codigo === 'credencial_invalida') {
      return { titulo: 'Telefone ou senha não conferem', frase: 'Verifique o DDD e tente de novo.' };
    }
    if (erro.status === 429) {
      return { titulo: 'Muitas tentativas', frase: 'Espere 15 minutos e tente de novo.' };
    }
    if (erro.status === 422) {
      return { titulo: 'Não deu para entrar com esses dados', frase: 'Confira o telefone e a senha e tente de novo.' };
    }
  }
  return { titulo: 'Não deu para entrar agora', frase: 'Tente de novo em instantes.' };
}

// O servidor respondeu que não: não há sessão nova a caminho.
function recusou(erro: unknown): boolean {
  return erro instanceof FalhaDaApi && [401, 422, 429].includes(erro.status);
}

function sessaoAberta(estado: string): boolean {
  return estado === 'dentro' || estado === 'termo';
}

export function Entrar() {
  const roteador = useRouter();
  const sessao = usarSessao();
  const [telefone, setTelefone] = useState('');
  const [senha, setSenha] = useState('');
  const [erroTelefone, setErroTelefone] = useState<string>();
  const [erroSenha, setErroSenha] = useState<string>();
  const [aviso, setAviso] = useState<AvisoDeErro>();
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  const campoTelefone = useRef<TextInput>(null);
  const campoSenha = useRef<TextInput>(null);
  // O login pode valer e a leitura da conta falhar logo depois. A sessão abre sozinha mais tarde, e
  // a tela segue o estado. Sem envio, sessão já aberta fica onde está.
  const aguardando = useRef<string | null>(null);

  useEffect(() => {
    // Só a conta deste telefone: num aparelho dividido, a sessão antiga de outra pessoa pode abrir antes.
    const telefoneDaConta = sessaoAberta(sessao.estado) ? sessao.eu?.usuario.telefone : undefined;
    if (telefoneDaConta && telefoneDaConta === aguardando.current) {
      aguardando.current = null;
      roteador.replace('/');
    }
  }, [sessao, roteador]);

  async function enviar(): Promise<void> {
    if (travado.current) return;
    const fone = lerTelefone(telefone);
    const semFone = fone === null ? MENSAGEM_TELEFONE : undefined;
    const semSenha = senha.length === 0 ? MENSAGEM_SENHA : undefined;
    setErroTelefone(semFone);
    setErroSenha(semSenha);
    setAviso(undefined);
    if (fone === null || semSenha) {
      (fone === null ? campoTelefone : campoSenha).current?.focus();
      return;
    }

    travado.current = true;
    setEnviando(true);
    try {
      await entrar(fone, senha);
      aguardando.current = null;
      roteador.replace('/');
    } catch (erro) {
      aguardando.current = recusou(erro) ? null : fone;
      setAviso(avisoDe(erro));
    } finally {
      travado.current = false;
      setEnviando(false);
    }
  }

  return (
    <MolduraDeAcesso titulo="Entrar">
      {/* A região vazia não pode contar no espaço entre os blocos: o aviso traz a própria margem. */}
      <View>
        <RegiaoViva urgente>
          {aviso ? (
            <View style={estilo.aviso}>
              <Aviso tipo="atraso" titulo={aviso.titulo}>
                {aviso.frase}
              </Aviso>
            </View>
          ) : null}
        </RegiaoViva>
        <View style={estilo.campos}>
          <Campo
            ref={campoTelefone}
            rotulo="Telefone com DDD"
            tipo="telefone"
            valor={telefone}
            aoAlterar={setTelefone}
            erro={erroTelefone}
            testID="entrar-telefone"
          />
          <Campo
            ref={campoSenha}
            rotulo="Senha"
            senha
            valor={senha}
            aoAlterar={setSenha}
            erro={erroSenha}
            aoEnviar={() => void enviar()}
            testID="entrar-senha"
          />
          <Botao tipo="cheio" rotulo="Entrar" aoTocar={() => void enviar()} ocupado={enviando} testID="entrar-acao" />
        </View>
      </View>

      <Texto papel="menor" cor="texto-2">
        Esqueceu a senha? Peça um link novo ao responsável.
      </Texto>
    </MolduraDeAcesso>
  );
}

const estilo = StyleSheet.create({
  aviso: {
    marginBottom: tokens.espaco[6],
  },
  campos: {
    gap: tokens.espaco[6],
  },
});
