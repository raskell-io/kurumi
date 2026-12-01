/**
 * Adding practice exams and solutions (the part of exercises.ts that
 * touches files and the database). An exam's PDF is attached to a note
 * in the folder "Practice exams", and a solution's photo is added to
 * that note, so both travel with sync, export and backups like any
 * attachment and can be looked at as a plain note.
 */

import { get } from 'svelte/store';
import { storeAttachment } from '$lib/attachments';
import { addExam, addFolder, addMemoryObject, folders, getMemoryObject, updateExercise, updateMemoryObject } from '$lib/db';
import { storeBlob } from '$lib/db/blob-store';
import type { Exam, Exercise } from '$lib/db/types';
import { pdfDocument, pdfLines } from '$lib/pdf';
import { proposeExercises } from './exercises';

/** The folder's stored name: data, like a note's title, so not translated. */
export const EXAMS_FOLDER = 'Practice exams';

function examsFolder(): string {
	const found = get(folders).find((f) => f.parentId === null && f.name === EXAMS_FOLDER);
	return (found ?? addFolder(EXAMS_FOLDER, null)).id;
}

export const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

export interface Added {
	exam: Exam | null;
	name: string;
	/** Exercises found by their numbering. */
	found: number;
}

/**
 * Take PDFs in as exams: keep each file in a note, read its text, and
 * mark the exercises its numbering shows. A file that can't be read as
 * a PDF is skipped (`exam: null`).
 */
export async function addExamFiles(files: File[]): Promise<Added[]> {
	const out: Added[] = [];
	for (const file of files.filter(isPdf)) {
		const stored = await storeAttachment(file);
		try {
			const doc = await pdfDocument(stored.ref);
			const found = proposeExercises(await pdfLines(doc)).filter((p) => p.parts.length > 0);
			const note = addMemoryObject(stored.name.replace(/\.pdf$/i, ''), `${stored.markdown}\n`, examsFolder());
			out.push({ exam: addExam({ ref: stored.ref, name: stored.name, noteId: note.id, pages: doc.numPages }, found), name: stored.name, found: found.length });
		} catch {
			out.push({ exam: null, name: file.name, found: 0 });
		}
	}
	return out;
}

/** Keep a picture as an exercise's solution: stored, linked from the exam's note, noted on the exercise. */
export async function attachSolution(exercise: Exercise, exam: Exam, file: File): Promise<void> {
	const ref = await storeBlob(file, file.type || 'image/jpeg');
	const note = getMemoryObject(exam.noteId);
	// Without the note the picture would have nothing that carries it to other devices: the note is made anew.
	const line = `![Solution ${exercise.label}](${ref})`;
	if (note && !note.deletedAt) updateMemoryObject(note.id, { bodyMarkdown: `${note.bodyMarkdown.trimEnd()}\n\n${line}\n` });
	else addMemoryObject(exam.name.replace(/\.pdf$/i, ''), `[${exam.name}](${exam.ref})\n\n${line}\n`, examsFolder());
	updateExercise(exercise.id, { solutionRef: ref });
}
