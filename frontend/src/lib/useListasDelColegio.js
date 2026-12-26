import { useState, useEffect, useRef } from 'react';
import { fetchLookups } from '../api';
import * as log from '../logger';
import { listasQueFaltan } from './listasDelColegio';

/**
 * Pide las listas del colegio para un paso y dice cuáles faltan, con su reintento de verdad.
 *
 * - `alLlegar(respuesta)` solo se llama con una respuesta; lo que ya había llegado no lo borra ni un fallo
 *   ni una respuesta a medias.
 * - `cuales`: las que faltan, por su nombre en la respuesta; `faltan`: si falta alguna.
 * - `reintentar()` va a la red aunque haya copia: la copia puede ser justo la respuesta incompleta.
 */
export function useListasDelColegio({ paso, claves, idioma, alLlegar }) {
  const [cuales, setCuales]     = useState([]);
  const [pidiendo, setPidiendo] = useState(false);
  const turno  = useRef(0);        // una respuesta que llega tarde no pisa a la última pedida
  const previa = useRef(null);     // lo último que se enseñó

  const pedir = (opciones) => {
    const mio = ++turno.current;
    setPidiendo(true);
    fetchLookups(idioma, opciones)
      .then((data) => {
        if (mio !== turno.current) return;
        // Un vuelo de precarga que falló resuelve sin datos: no es una respuesta.
        if (!data) throw new Error('respuesta sin datos');
        setPidiendo(false);
        const sinLlegar = listasQueFaltan(data, claves);
        if (sinLlegar.length) log.warn(`${paso}: falta alguna lista del colegio`, { motivo: 'LISTA_VACIA' });
        const yaEstaban = sinLlegar.filter((c) => !listasQueFaltan(previa.current, [c]).length);
        const juntas = { ...data };
        yaEstaban.forEach((c) => { juntas[c] = previa.current[c]; });
        previa.current = juntas;
        setCuales(listasQueFaltan(juntas, claves));
        alLlegar(juntas);
      })
      .catch((err) => {
        if (mio !== turno.current) return;
        log.error(`${paso}: fetchLookups failed`, { message: err && err.message });
        if (!previa.current) setCuales(claves);
        setPidiendo(false);
      });
  };

  useEffect(() => { pedir(); }, [idioma]); // eslint-disable-line

  return { faltan: cuales.length > 0, cuales, pidiendo, reintentar: () => pedir({ deNuevo: true }) };
}
