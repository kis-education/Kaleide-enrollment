import { useState, useEffect, useRef } from 'react';
import { fetchLookups } from '../api';
import * as log from '../logger';
import { faltaAlgunaLista } from './listasDelColegio';

/**
 * Pide las listas del colegio para un paso y dice si faltó alguna, con su reintento de verdad.
 *
 * - `alLlegar(respuesta)` solo se llama con una respuesta; ni un fallo ni una respuesta a medias borran lo
 *   completo que ya hubiera en pantalla.
 * - `alFallar()` solo si el paso sigue sin haber recibido nunca sus listas completas.
 * - `reintentar()` va a la red aunque haya copia: la copia puede ser justo la respuesta incompleta.
 */
export function useListasDelColegio({ paso, claves, idioma, alLlegar, alFallar }) {
  const [faltan, setFaltan]     = useState(false);
  const [pidiendo, setPidiendo] = useState(false);
  const turno  = useRef(0);        // una respuesta que llega tarde no pisa a la última pedida
  const llegaron = useRef(false);

  const pedir = (opciones) => {
    const mio = ++turno.current;
    setPidiendo(true);
    fetchLookups(idioma, opciones)
      .then((data) => {
        if (mio !== turno.current) return;
        // Un vuelo de precarga que falló resuelve sin datos: no es una respuesta.
        if (!data) throw new Error('respuesta sin datos');
        setPidiendo(false);
        const falta = faltaAlgunaLista(data, claves);
        if (falta) log.warn(`${paso}: falta alguna lista del colegio`, { motivo: 'LISTA_VACIA' });
        // Lo completo que ya hay en pantalla no se cambia por una respuesta a medias.
        if (falta && llegaron.current) return;
        llegaron.current = !falta;
        setFaltan(falta);
        alLlegar(data);
      })
      .catch((err) => {
        if (mio !== turno.current) return;
        log.error(`${paso}: fetchLookups failed`, { message: err && err.message });
        if (!llegaron.current) { setFaltan(true); if (alFallar) alFallar(); }
        setPidiendo(false);
      });
  };

  useEffect(() => { pedir(); }, [idioma]); // eslint-disable-line

  return { faltan, pidiendo, reintentar: () => pedir({ deNuevo: true }) };
}
