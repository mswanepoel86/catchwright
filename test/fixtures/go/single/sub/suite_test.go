package sub

import (
	"testing"

	"github.com/stretchr/testify/suite"
)

type addSuite struct{ suite.Suite }

func (s *addSuite) TestAddMore() { s.Equal(4, Add(2, 2)) }

func TestAddSuite(t *testing.T) { suite.Run(t, new(addSuite)) }
