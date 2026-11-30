import { z } from 'zod';

/** A tournament's handle as a host address carries it. */
export const hostHandleSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);
