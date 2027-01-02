import { z } from 'zod';
import { MAX_COURSE } from './order-schemas';

/**
 * Courses are numbered on order lines (1, 2, 3 ...). Each business names them; a number without a
 * name (an old order, or a name removed later) shows as "Course n".
 */
export const DEFAULT_COURSE_NAMES = ['Starters', 'Mains', 'Desserts'] as const;

export const courseNamesSchema = z
  .array(z.string().trim().min(1).max(40))
  .min(1)
  .max(MAX_COURSE)
  .refine((names) => new Set(names.map((n) => n.toLowerCase())).size === names.length, {
    message: 'Course names must be different',
  });

export const updateCourseNamesSchema = z.object({ courseNames: courseNamesSchema });

export const courseName = (names: readonly string[], course: number): string =>
  names[course - 1] ?? `Course ${course}`;
