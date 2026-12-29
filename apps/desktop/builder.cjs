// The default npm package command always produces a development preview.
module.exports = require('./packaging.cjs').configuration('preview', process.platform, process.arch)
