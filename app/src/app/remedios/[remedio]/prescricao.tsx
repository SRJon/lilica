import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { usarPaciente } from '../../../api/cliente';
import { usarRemedio } from '../../../api/consultas';
import { SemFicha } from '../../../telas/FichaDoRemedio';
import { AbrirPrescricao } from '../../../telas/FormPrescricao';

type Parametro = string | string[] | undefined;
const primeiro = (valor: Parametro) => (Array.isArray(valor) ? valor[0] : valor);

export default function PrescricaoDoRemedio() {
  const parametros = useLocalSearchParams<{ remedio: string | string[]; prescricao?: string | string[]; modo?: string | string[] }>();
  const id = primeiro(parametros.remedio) ?? '';
  const pedida = primeiro(parametros.prescricao);
  const modo = primeiro(parametros.modo);
  const consulta = usarRemedio(usarPaciente().id, id);
  const [guardadoEm] = useState(consulta.dataUpdatedAt);
  // Como no cadastro: só abre com leitura boa desta visita. O dado guardado pode ter prescrição já trocada.
  if (!consulta.data || consulta.dataUpdatedAt === guardadoEm) return <SemFicha consulta={{ ...consulta, data: undefined }} />;
  return <AbrirPrescricao key={`${id} ${pedida ?? ''} ${modo ?? ''}`} ficha={consulta.data} pedida={pedida} nova={modo === 'nova'} voltar={modo === 'voltar'} />;
}
