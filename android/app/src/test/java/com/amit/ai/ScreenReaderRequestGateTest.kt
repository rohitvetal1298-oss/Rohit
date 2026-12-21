package com.amit.ai

import org.junit.Assert.*
import org.junit.Test

class ScreenReaderRequestGateTest {
    @Test fun onlyOneTaskCanBePending() {
        val first = ScreenReaderRequestGate.Task(1L, "ReadScreen", null)
        val second = ScreenReaderRequestGate.Task(2L, "FindText", "Continue")
        assertTrue(ScreenReaderRequestGate.begin(first))
        assertFalse(ScreenReaderRequestGate.begin(second))
        assertEquals(first, ScreenReaderRequestGate.current())
        ScreenReaderRequestGate.clear(first)
        assertNull(ScreenReaderRequestGate.current())
        assertTrue(ScreenReaderRequestGate.begin(second))
        ScreenReaderRequestGate.clear(second)
    }

    @Test fun clearingStaleTaskDoesNotClearNewTask() {
        val first = ScreenReaderRequestGate.Task(3L, "ReadScreen", null)
        val second = ScreenReaderRequestGate.Task(4L, "FindText", "OK")
        assertTrue(ScreenReaderRequestGate.begin(first))
        ScreenReaderRequestGate.clear(second)
        assertEquals(first, ScreenReaderRequestGate.current())
        ScreenReaderRequestGate.clear(first)
    }
}
