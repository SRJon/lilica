import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, SemRede, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Folha } from '../componentes/Folha';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Texto } from '../componentes/Texto';
import { diaEHora, horaCurta } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { fatoDoRegistro, type Registro } from './ItemDaLinha';

const MAXIMO_DO_MOTIVO = 500;
// Anular uma dose altera o estoque e a situação do dia.
const AFETADAS = ['registros', 'resumo', 'doses', 'remedios', 'reposicoes'];

interface AnularProps {
  registro: Registro | null;
  aoFechar: () => void;
  aoAnular: (registro: Registro) => void;
  aoSair: () => void;
}

export function Anular({ registro, aoFechar, aoAnular, aoSair }: AnularProps) {
  // Com o envio em curso a folha não fecha: a pessoa ficaria sem saber o resultado.
  const [ocupado, setOcupado] = useState(false);
  return (
    <Folha aberta={registro !== null} titulo="Marcar como errado" aoFechar={() => (ocupado ? undefined : aoFechar())} aoSair={aoSair}>
      {registro ? (
        <Formulario key={registro.id} registro={registro} ocupado={ocupado} aoOcupar={setOcupado} aoAnular={() => aoAnular(registro)} />
      ) : null}
    </Folha>
  );
}

interface FormularioProps {
  registro: Registro;
  ocupado: boolean;
  aoOcupar: (ocupado: boolean) => void;
  aoAnular: () => void;
}

function Formulario({ registro, ocupado, aoOcupar, aoAnular }: FormularioProps) {
  const { id: paciente, fuso } = usarPaciente();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState<{ campo?: string; geral?: string }>({});
  const emCurso = useRef(false);
  // Um envio anterior pode ter chegado ao servidor sem a resposta voltar.
  const incerto = useRef(false);

  const atualizar = () => {
    for (const chave of AFETADAS) void consultas.invalidateQueries({ queryKey: [paciente, chave] });
  };

  async function anular() {
    if (emCurso.current) return;
    const campo = erroDoMotivo(motivo);
    setErro({ campo });
    if (campo) return;
    emCurso.current = true;
    aoOcupar(true);
    try {
      await pedir('POST', `/api/pacientes/${paciente}/registros/${registro.id}/anular`, { motivo: motivo.trim() });
      mostraRecado('Registro marcado como errado');
      aoAnular();
    } catch (falha) {
      setErro({ geral: fraseDaFalha(falha, incerto.current) });
      incerto.current ||= deixaDuvida(falha);
    } finally {
      // Também na falha: outra pessoa pode ter anulado, ou o envio pode ter chegado.
      atualizar();
      emCurso.current = false;
      aoOcupar(false);
    }
  }

  const hora = horaCurta(diaEHora(registro.ocorrido_em, fuso).hora);
  return (
    <View style={estilo.pilha}>
      <Texto papel="base" forte>{`${fatoDoRegistro(registro)}, às ${hora}`}</Texto>
      <Texto papel="base">
        {voltaAoEstoque(registro)
          ? 'O registro continua na lista, riscado. A dose volta para o estoque.'
          : 'O registro continua na lista, riscado, com o motivo.'}
      </Texto>
      <Campo
        rotulo="Motivo"
        valor={motivo}
        aoAlterar={setMotivo}
        erro={erro.campo}
        apoio="Por exemplo: digitei errado"
        linhas={2}
        testID="anular-motivo"
      />
      <RegiaoViva urgente>{erro.geral ? <Aviso tipo="atraso" titulo={erro.geral} /> : null}</RegiaoViva>
      <Botao tipo="cheio" rotulo="Marcar como errado" ocupado={ocupado} aoTocar={() => void anular()} testID="anular-acao" />
    </View>
  );
}

// O segundo relato da mesma dose nunca saiu do estoque, salvo se a resposta foi dose a mais.
function voltaAoEstoque({ dose, conflito }: Registro): boolean {
  return dose?.resultado === 'dada' && (!conflito || conflito.resolucao === 'dose_a_mais');
}

function erroDoMotivo(motivo: string): string | undefined {
  const texto = motivo.trim();
  if (!texto) return 'Escreva o motivo.';
  if (texto.length > MAXIMO_DO_MOTIVO) return `Use até ${MAXIMO_DO_MOTIVO} letras. Agora são ${texto.length}.`;
  return undefined;
}

function fraseDaFalha(falha: unknown, incerto: boolean): string {
  if (falha instanceof SemRede) return 'Sem internet. Confira na lista se o registro ficou riscado antes de tentar de novo.';
  if (falha instanceof FalhaDaApi) {
    if (falha.codigo === 'conflito_aberto') return 'Esta dose tem dois registros. Responda qual vale antes de marcar.';
    if (falha.codigo === 'registro_ja_anulado') {
      return incerto ? 'Este registro já está marcado como errado. Pode ter sido a sua tentativa anterior.' : 'Este registro já foi marcado como errado.';
    }
    if (falha.status === 403) return 'Você só pode marcar os seus registros.';
  }
  return 'Não deu para marcar. Tente de novo.';
}

const estilo = StyleSheet.create({
  pilha: {
    gap: tokens.espaco[4],
  },
});
