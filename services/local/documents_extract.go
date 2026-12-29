package main

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"encoding/xml"
	"errors"
	"io"
	"strings"
	"unicode/utf16"
)

// Best-effort, bounded, stdlib-only text extraction. Every stage caps the
// bytes it inflates or tokenizes so a hostile file costs bounded CPU/memory.

const (
	pdfMaxStreams       = 4000
	pdfMaxStreamInflate = 8 << 20
	pdfMaxTotalInflate  = 48 << 20
	docxMaxEntries      = 4000
	docxMaxXMLBytes     = 32 << 20
)

// ---- DOCX ----

func extractDOCXText(data []byte, maxOut int) (string, error) {
	bad := errors.New("That .docx file could not be read.")
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(zr.File) > docxMaxEntries {
		return "", bad
	}
	var doc *zip.File
	for _, f := range zr.File {
		if f.Name == "word/document.xml" {
			doc = f
			break
		}
	}
	if doc == nil || doc.UncompressedSize64 > docxMaxXMLBytes {
		return "", bad
	}
	rc, err := doc.Open()
	if err != nil {
		return "", bad
	}
	defer rc.Close()
	dec := xml.NewDecoder(io.LimitReader(rc, docxMaxXMLBytes))
	dec.Strict = false
	dec.Entity = map[string]string{}
	var out strings.Builder
	inText := false
	for out.Len() < maxOut {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			if out.Len() > 0 {
				break
			}
			return "", bad
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "t":
				inText = true
			case "tab":
				out.WriteByte('\t')
			case "br", "cr":
				out.WriteByte('\n')
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				inText = false
			case "p":
				out.WriteByte('\n')
			case "tc":
				out.WriteByte('\t')
			}
		case xml.CharData:
			if inText {
				out.Write(t)
			}
		}
	}
	return out.String(), nil
}

// ---- PDF ----

// extractPDFText inflates FlateDecode (or unfiltered) content streams and
// pulls string operands of text-showing operators. Fonts with custom or CID
// encodings come out as noise or nothing; that's acceptable for retrieval.
// partial reports that a cap was reached before the end of the file.
func extractPDFText(data []byte, maxOut int) (text string, partial bool, err error) {
	var out strings.Builder
	inflated := 0
	pos := 0
	for n := 0; out.Len() < maxOut; n++ {
		i := bytes.Index(data[pos:], []byte("stream"))
		if i < 0 {
			break
		}
		if n == pdfMaxStreams {
			partial = true
			break
		}
		kw := pos + i
		pos = kw + len("stream")
		if kw >= 3 && bytes.HasSuffix(data[:kw], []byte("end")) {
			continue // "endstream"
		}
		start := pos
		if start < len(data) && data[start] == '\r' {
			start++
		}
		if start < len(data) && data[start] == '\n' {
			start++
		}
		end := bytes.Index(data[start:], []byte("endstream"))
		if end < 0 {
			break
		}
		body := data[start : start+end]
		pos = start + end + len("endstream")

		dictStart := max(0, kw-1024)
		dict := data[dictStart:kw]
		if j := bytes.LastIndex(dict, []byte("obj")); j >= 0 {
			dict = dict[j:]
		}
		if bytes.Contains(dict, []byte("/Image")) || bytes.Contains(dict, []byte("/FontFile")) ||
			bytes.Contains(dict, []byte("/Length1")) || bytes.Contains(dict, []byte("/XRef")) ||
			bytes.Contains(dict, []byte("/ObjStm")) || bytes.Contains(dict, []byte("/Metadata")) {
			continue
		}
		var content []byte
		switch {
		case bytes.Contains(dict, []byte("/FlateDecode")):
			if bytes.Contains(dict, []byte("/DecodeParms")) {
				continue // predictors: not content streams in practice
			}
			budget := min(pdfMaxStreamInflate, pdfMaxTotalInflate-inflated)
			if budget <= 0 {
				partial = true
				break
			}
			zr, err := zlib.NewReader(bytes.NewReader(body))
			if err != nil {
				continue
			}
			content, _ = io.ReadAll(io.LimitReader(zr, int64(budget)))
			zr.Close()
			inflated += len(content)
		case bytes.Contains(dict, []byte("/Filter")):
			continue
		default:
			content = body
		}
		if len(content) > 0 && (bytes.Contains(content, []byte("Tj")) || bytes.Contains(content, []byte("TJ"))) {
			pdfContentText(content, &out, maxOut)
		}
	}
	text = out.String()
	if strings.TrimSpace(text) == "" {
		return "", partial, nil // stored as download-only; augment reports no text
	}
	return text, partial, nil
}

func pdfContentText(c []byte, out *strings.Builder, maxOut int) {
	var pending []string
	emit := func() {
		for _, s := range pending {
			out.WriteString(s)
		}
		pending = pending[:0]
	}
	i := 0
	for i < len(c) && out.Len() < maxOut {
		ch := c[i]
		switch {
		case ch == '(':
			s, n := pdfLiteral(c[i:])
			pending = append(pending, s)
			i += n
		case ch == '<' && i+1 < len(c) && c[i+1] != '<':
			s, n := pdfHex(c[i:])
			pending = append(pending, s)
			i += n
		case ch == '%':
			for i < len(c) && c[i] != '\n' && c[i] != '\r' {
				i++
			}
		case ch == '-' || ch == '.' || (ch >= '0' && ch <= '9'):
			j := i + 1
			for j < len(c) && (c[j] == '.' || (c[j] >= '0' && c[j] <= '9')) {
				j++
			}
			// large negative kerning inside TJ arrays reads as a word gap
			if ch == '-' && len(pending) > 0 && j-i >= 4 {
				pending = append(pending, " ")
			}
			i = j
		case (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch == '\'' || ch == '"' || ch == '*':
			j := i + 1
			for j < len(c) && ((c[j] >= 'A' && c[j] <= 'Z') || (c[j] >= 'a' && c[j] <= 'z') || c[j] == '*') {
				j++
			}
			switch string(c[i:j]) {
			case "Tj", "TJ":
				emit()
			case "'", "\"":
				out.WriteByte('\n')
				emit()
			case "T*", "Td", "TD", "ET":
				pending = pending[:0]
				if s := out.String(); len(s) > 0 && s[len(s)-1] != '\n' {
					out.WriteByte('\n')
				}
			case "Tm":
				pending = pending[:0]
				out.WriteByte(' ')
			default:
				pending = pending[:0]
			}
			i = j
		default:
			i++
		}
	}
}

func pdfLiteral(c []byte) (string, int) {
	var b []byte
	depth := 0
	i := 0
	for i < len(c) {
		ch := c[i]
		switch {
		case ch == '\\' && i+1 < len(c):
			i++
			e := c[i]
			switch e {
			case 'n':
				b = append(b, '\n')
			case 'r':
				b = append(b, '\r')
			case 't':
				b = append(b, '\t')
			case 'b', 'f':
			case '\r', '\n':
				if e == '\r' && i+1 < len(c) && c[i+1] == '\n' {
					i++
				}
			default:
				if e >= '0' && e <= '7' {
					v, k := 0, 0
					for k < 3 && i < len(c) && c[i] >= '0' && c[i] <= '7' {
						v = v*8 + int(c[i]-'0')
						i++
						k++
					}
					i--
					b = append(b, byte(v))
				} else {
					b = append(b, e)
				}
			}
		case ch == '(':
			if depth > 0 {
				b = append(b, ch)
			}
			depth++
		case ch == ')':
			depth--
			if depth == 0 {
				return pdfDecodeString(b), i + 1
			}
			b = append(b, ch)
		default:
			b = append(b, ch)
		}
		i++
	}
	return pdfDecodeString(b), i
}

func pdfHex(c []byte) (string, int) {
	var b []byte
	hi := -1
	i := 1
	for ; i < len(c) && c[i] != '>'; i++ {
		v := hexVal(c[i])
		if v < 0 {
			continue
		}
		if hi < 0 {
			hi = v
		} else {
			b = append(b, byte(hi<<4|v))
			hi = -1
		}
	}
	if hi >= 0 {
		b = append(b, byte(hi<<4))
	}
	return pdfDecodeString(b), i + 1
}

func hexVal(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

func pdfDecodeString(b []byte) string {
	if len(b) >= 2 && b[0] == 0xFE && b[1] == 0xFF {
		u := make([]uint16, 0, len(b)/2)
		for i := 2; i+1 < len(b); i += 2 {
			u = append(u, uint16(b[i])<<8|uint16(b[i+1]))
		}
		return string(utf16.Decode(u))
	}
	var s strings.Builder
	for _, x := range b {
		switch {
		case x == '\n' || x == '\t':
			s.WriteByte(x)
		case x < 0x20 || x == 0x7f:
			// drop control bytes (often glyph IDs from CID fonts)
		default:
			s.WriteRune(rune(x)) // Latin-1 ≈ PDFDocEncoding
		}
	}
	return s.String()
}
