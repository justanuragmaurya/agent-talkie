-- Claims name the components they build or change and the wires
-- (component -> component connections) they add or change, so overlap
-- warnings can catch two agents working on the same piece or connection.
ALTER TABLE "claims" ADD COLUMN     "components" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "wires" TEXT[] DEFAULT ARRAY[]::TEXT[];
