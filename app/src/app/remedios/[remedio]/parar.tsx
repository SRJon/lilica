import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { usarPaciente } from '../../../api/cliente';
import { usarRemedio } from '../../../api/consultas';
import { SemFicha } from '../../../telas/FichaDoRemedio';
import { PararRemedio } from '../../../telas/PararRemedio';

export default function RotaDeParar() {
  const { remedio } = useLocalSearchParams<{ remedio: string | string[] }>();
  const id = Array.isArray(remedio) ? remedio[0] : remedio;
  const consulta = usarRemedio(usarPaciente().id, id);
  const [guardadoEm] = useState(consulta.dataUpdatedAt);
  // Como no cadastro: só abre com leitura boa desta visita. A dose guardada pode já ser outra.
  if (!consulta.data || consulta.dataUpdatedAt === guardadoEm) return <SemFicha consulta={{ ...consulta, data: undefined }} />;
  return <PararRemedio key={id} ficha={consulta.data} />;
}
