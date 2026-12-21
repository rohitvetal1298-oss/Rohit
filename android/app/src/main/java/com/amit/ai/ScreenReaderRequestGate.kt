package com.amit.ai

import java.util.concurrent.atomic.AtomicReference

/** Enforces exactly one outstanding on-demand screen-reading request. */
internal object ScreenReaderRequestGate {
    data class Task(val id: Long, val kind: String, val query: String?)
    private val pending = AtomicReference<Task?>(null)

    fun begin(task: Task): Boolean = pending.compareAndSet(null, task)
    fun current(): Task? = pending.get()
    fun clear(task: Task) { pending.compareAndSet(task, null) }
}
