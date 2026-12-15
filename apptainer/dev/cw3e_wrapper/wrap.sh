#!/bin/sh
# Dev stand-in for the CW3E VM's web server, which pastes the CW3E site's head
# tags, header and footer into every portal page. Same insertion points:
# head_insert.html before </head>, header.html after <body ...>, footer.html
# before </body>. The three files are our own stand-ins: they look like the
# CW3E header and footer and carry the page-wide CSS the CW3E site applies.
d=$(dirname "$0")
exec awk -v head="$d/head_insert.html" -v header="$d/header.html" -v footer="$d/footer.html" '
function paste(file,  line) { while ((getline line < file) > 0) print line; close(file) }
!h && tolower($0) ~ /<\/head>/       { paste(head); h = 1 }
!f && tolower($0) ~ /<\/body>/       { paste(footer); f = 1 }
                                     { print }
!b && tolower($0) ~ /<body[^>]*>/    { paste(header); b = 1 }
'
