'use strict'
// Azaris Community replacement for lazy-val 1.0.5 (see README.md).
// Same public API: new Lazy(creator), .hasValue, .value (get and set).

const UNSET = Symbol('unset')

class Lazy {
  #factory
  #cached = UNSET

  constructor(creator) {
    this.#factory = creator
  }

  // True once the value was read or assigned.
  get hasValue() {
    return this.#cached !== UNSET
  }

  // The first read calls the creator; later reads return the same result.
  // A creator that throws leaves the value unset, so the next read retries.
  get value() {
    if (this.#cached === UNSET) this.#cached = this.#factory()
    return this.#cached
  }

  set value(next) {
    this.#cached = next
    this.#factory = null
  }
}

exports.Lazy = Lazy
