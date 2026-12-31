/**
 * 霊園の地図のバリデーションスキーマ
 */
import { z } from 'zod';

const point = z.tuple([z.number(), z.number()]);

const baseShape = z.object({
  kind: z.enum([
    'forest',
    'ground',
    'lawn',
    'path',
    'parking',
    'road',
    'slope',
    'water',
    'building',
  ]),
  points: z.array(point).min(2),
  /** ある時は線（道など）、無い時は面 */
  width: z.number().positive().optional(),
  /** 区の地色より上に描く */
  over: z.boolean().optional(),
  cap: z.enum(['round', 'butt', 'square']).optional(),
});

const landmark = z.object({
  label: z.string().min(1),
  at: point,
  size: z.number().positive().optional(),
  angle: z.number().optional(),
});

const section = z.object({
  key: z.string().min(1).max(50),
  period: z.string().min(1),
  title: z.string().min(1),
  labelAt: point.nullable(),
  plotMapIds: z.array(z.string().min(1).max(50)),
  areas: z.array(z.string().min(1)),
  prefix: z.string().min(1).optional(),
  outline: z.array(z.array(point).min(3)),
  size: z.number().positive().optional(),
  angle: z.number().optional(),
});

const frame = z
  .object({
    sourceKey: z.string().min(1).max(100),
    kind: z.enum(['grave', 'facility']),
    sectionKey: z.string().min(1).max(50),
    label: z.string().min(1).max(200).nullable(),
    corners: z.array(point).min(3),
    unsellable: z.boolean().default(false),
  })
  .refine((value) => value.kind !== 'grave' || value.corners.length === 4, {
    message: 'お墓の枠の角は4つにしてください',
    path: ['corners'],
  });

const isUnique = (values: string[]): boolean => new Set(values).size === values.length;

/** 取り込みの命令に渡すファイル */
export const cemeteryMapFileSchema = z
  .object({
    version: z.literal(1),
    name: z.string().min(1).max(100),
    width: z.number().positive(),
    height: z.number().positive(),
    base: z.array(baseShape),
    landmarks: z.array(landmark),
    sections: z.array(section).min(1),
    frames: z.array(frame).min(1),
  })
  .refine((file) => isUnique(file.sections.map((item) => item.key)), {
    message: '区の目印（key）が重なっています',
    path: ['sections'],
  })
  .refine((file) => isUnique(file.frames.map((item) => item.sourceKey)), {
    message: '枠の目印（sourceKey）が重なっています',
    path: ['frames'],
  })
  .refine(
    (file) => {
      const keys = new Set(file.sections.map((item) => item.key));
      return file.frames.every((item) => keys.has(item.sectionKey));
    },
    { message: '区の一覧に無い区の枠があります', path: ['frames'] }
  );

export type CemeteryMapFile = z.infer<typeof cemeteryMapFileSchema>;

export const cemeteryMapFrameParamsSchema = z.object({
  frameId: z.uuid('枠の指定が正しくありません'),
});

export const cemeteryMapSearchQuerySchema = z.object({
  q: z
    .string('探す言葉を入れてください')
    .trim()
    .min(1, '探す言葉を入れてください')
    .max(100, '探す言葉は100文字までです'),
  page: z.coerce.number().int().min(1).default(1),
});

export const cemeteryMapLocateQuerySchema = z.object({
  contractPlotId: z.uuid('契約の指定が正しくありません'),
});
