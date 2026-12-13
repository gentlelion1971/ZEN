import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeMathDelimiters} from '../../src/renderer/src/components/math-delimiters.ts';
test('ordinary prose and escaped Windows paths remain literal in renderer mode',()=>{const text='## Files\n\nC:\\new\\project\\application.pdf\n\nGPA 4.75 / 5\n\n- AP Physics\n- Biology';assert.equal(normalizeMathDelimiters(text,false),text);assert.equal(normalizeMathDelimiters('Solve \\(x^2=4\\).',false),'Solve $x^2=4$.');});
